// #3310: the rules of board.ts, hex.ts, bot-moments.ts and bot-moment-queue.ts that no other proof noticed when they were broken
// one at a time. Each check below fails when its rule is broken; the PR lists the fault behind each one.
//   Board: a deal with no seed is random, names and targets fall back, the title island, and a tile sits amid its corners.
//   Practice lines: exact words, targets and counts for trades, goods, setup and the wastes.
//   Online summaries: upgrades, two buys, and the last push of a game, when the fortune counts are gone.
//   The host's feed: what an envelope must hold, resent asks, stale boards and new games.
//   The line queue: order, what each line carries, the cap with overflow lines, a reset, and the real clock.
// Node only, no browser. Run: npm run board-moments-gaps-prove
import assert from "node:assert/strict";
import { createGame, DEMO_SEED, demoBoard, worldOfHex } from "../src/lib/game/board.ts";
import { createBotMomentQueue, LINE_MS } from "../src/lib/game/bot-moment-queue.ts";
import { createBotMomentFeed, listenBotMoments, observeSnapshot, projectAction } from "../src/lib/game/bot-moments.ts";
import { hexCorners, hexToWorld } from "../src/lib/game/hex.ts";
import { applyAction, legalRoads, legalSettle } from "../src/lib/game/rules.ts";

let checks = 0;
const failed = [];
// Every check runs, so one broken rule shows all it breaks.
function check(name, run) {
  checks++;
  try {
    run();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed.push(name);
    console.log(`FAIL ${name}: ${String(e.message).replace(/\s+/g, " ").slice(0, 300)}`);
  }
}
const eq = assert.deepEqual;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} is not ${b}`);
const humans = [{ name: "Ember" }];

// ---- Board ----
check("a deal with no seed is random", () => {
  // 40 draws from a billion seeds: a repeat, or a seed under 1000 each time, does not happen by chance.
  const seeds = Array.from({ length: 40 }, () => createGame({ humans, bots: 2 }).seed);
  assert.ok(new Set(seeds).size > 35, `40 deals gave ${new Set(seeds).size} different seeds`);
});
check("a person with no name gets the seat's own name", () => {
  const [a, b] = createGame({ seed: 1, humans: [{ name: "" }, { name: "Mira" }], bots: 1 }).players;
  assert.ok(a.name, "seat 0 has a name");
  assert.ok(!/bot/i.test(a.name), "and it is not a bot's");
  eq([a.kind, b.name], ["human", "Mira"]);
});
check("only 7 and 10 are point targets", () => {
  eq([7, 10, 5, 12, undefined].map((victoryTarget) => createGame({ seed: 1, humans, bots: 2, victoryTarget }).victoryTarget), [7, 10, 10, 10, 10]);
});
check("the title island is the repo's own seed with three seats", () => {
  const demo = demoBoard();
  eq([DEMO_SEED, demo.seed, demo.players.map((p) => p.kind)], [20260921, 20260921, ["human", "bot", "bot"]]);
  eq(demo.hexes, createGame({ seed: 20260921, humans, bots: 2 }).hexes);
});
check("every tile is drawn in the middle of its own six corners", () => {
  const g = createGame({ seed: 3, humans, bots: 2 });
  for (const h of g.hexes) {
    const own = g.vertices.filter((v) => v.hexes.includes(h.id));
    assert.equal(own.length, 6, `${h.id} has six corners`);
    const at = worldOfHex(h);
    near(own.reduce((n, v) => n + v.x, 0) / 6, at.x, `${h.id} x`);
    near(own.reduce((n, v) => n + v.z, 0) / 6, at.z, `${h.id} z`);
  }
});
check("a hex size scales the centre and the corners alike", () => {
  for (const [q, r] of [[0, 0], [2, -1], [-1, 2]]) {
    const one = hexToWorld(q, r, 1), three = hexToWorld(q, r, 3);
    near(three.x, 3 * one.x, "centre x");
    near(three.z, 3 * one.z, "centre z");
    near(one.x, Math.sqrt(3) * (q + r / 2), "unit centre x");
    near(one.z, 1.5 * r, "unit centre z");
    const small = hexCorners(q, r, 1);
    hexCorners(q, r, 3).forEach((c, i) => {
      near(c.x, 3 * small[i].x, `corner ${i} x`);
      near(c.z, 3 * small[i].z, `corner ${i} z`);
      near(Math.hypot(c.x - three.x, c.z - three.z), 3, `corner ${i} is 3 from the centre`);
    });
  }
});

// ---- A classic game past setup: p0 a person, p1 to p3 bots, p1 to move ----
const apply = (state, actor, action) => {
  const res = applyAction(state, actor, action);
  assert.ifError(res.error);
  return res.state;
};
const bag = (some = {}) => ({ timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, ...some });
const middle = (() => {
  let g = createGame({ humans, bots: 3, seed: 720 });
  Object.assign(g, { phase: "setupSettle", rollOff: null, current: "p0" });
  while (g.phase.startsWith("setup")) {
    const a = g.current;
    g = apply(g, a, g.phase === "setupSettle" ? { type: "setupSettle", vertexId: legalSettle(g, a, true)[0] } : { type: "setupRoad", edgeId: legalRoads(g, a, true)[0] });
  }
  return g;
})();
// A fresh copy each time, with empty hands and public fortune counts, then `edit`.
function game(edit = () => {}) {
  const g = structuredClone(middle);
  Object.assign(g, { phase: "main", current: "p1", dice: [3, 4] });
  for (const p of g.players) Object.assign(p, { resources: bag(), fortunes: 0 });
  for (const v of g.vertices) v.harbor = null;
  edit(g);
  return g;
}
const told = (before, action, actor = "p1") => projectAction(before, apply(before, actor, action), action, actor);
// The next push of the same game, `by` commits later.
const later = (g, edit, by = 1) => {
  const next = structuredClone(g);
  next.seq += by;
  edit(next);
  return next;
};

// ---- Practice lines ----
check("a bank trade says its real rate, and 'at a dock' only below 4", () => {
  const trade = (harbor) => {
    const g = game((s) => {
      s.players[1].resources = bag({ grain: 4 });
      if (harbor) s.vertices.find((v) => v.building?.playerId === "p1").harbor = harbor;
    });
    return told(g, { type: "bankTrade", give: "grain", want: "clay" }).text;
  };
  eq([trade(null), trade("any"), trade("grain")], ["Tide trades 4 Wheat for 1 Brick with the bank", "Tide trades 3 Wheat for 1 Brick at a dock", "Tide trades 2 Wheat for 1 Brick at a dock"]);
});
check("Plenty names both goods and counts two", () => {
  const plenty = (resources) => {
    const m = told(game((g) => void (g.players[1].hidden.plenty = 1)), { type: "playPlenty", resources });
    return [m.text, m.count];
  };
  eq(plenty(["wool", "ore"]), ["Tide plays Plenty and takes 1 Sheep and 1 Stone", 2]);
  eq(plenty(["ore", "ore"]), ["Tide plays Plenty and takes 2 Stone", 2]);
});
check("Monopoly carries how many goods it took", () => {
  const g = game((s) => {
    s.players[1].hidden.monopoly = 1;
    s.players[0].resources.grain = 2;
    s.players[3].resources.grain = 1;
  });
  eq(told(g, { type: "playMonopoly", resource: "grain" }).count, 3);
});
check("a setup path is told, and an outpost points at its corner", () => {
  const g = createGame({ humans, bots: 2, seed: 9 });
  Object.assign(g, { phase: "setupSettle", rollOff: null, current: "p1" });
  const vertexId = legalSettle(g, "p1", true)[0];
  const settled = apply(g, "p1", { type: "setupSettle", vertexId });
  eq(told(g, { type: "setupSettle", vertexId }).targets, [vertexId]);
  const edgeId = legalRoads(settled, "p1", true)[0];
  const m = told(settled, { type: "setupRoad", edgeId });
  eq([m?.kind, m?.text, m?.targets], ["path", "Tide lays a path", [edgeId]]);
});
check("a wayfarer sent to the wastes says so", () => {
  const g = game((s) => {
    s.phase = "robber";
    s.robberHex = s.hexes.find((h) => h.pip).id;
  });
  const hexId = g.hexes.find((h) => h.terrain === "waste").id;
  eq(told(g, { type: "moveRobber", hexId, stealFrom: null }).text, "Tide moves the wayfarer to the wastes");
});
check("a copy of the board at the same seq is no commit", () => {
  const g = game();
  eq(projectAction(g, structuredClone(g), { type: "buyCard" }, "p1"), null);
});

// ---- Online summaries ----
const outpostOf = (g, id) => g.vertices.find((v) => v.building?.playerId === id && v.building.kind === "outpost").id;
const at = (g, id) => g.vertices.find((v) => v.id === id);
const seen = (before, after) => observeSnapshot(before, after).map((m) => [m.kind, m.text, m.targets, m.count]);
check("online: an upgrade is told and points at its corner", () => {
  const g = game();
  const v = outpostOf(g, "p1");
  eq(seen(g, later(g, (n) => void (at(n, v).building.kind = "stronghold"))), [["stronghold", "Tide raises a stronghold", [v], undefined]]);
});
check("online: an outpost points at its corner", () => {
  const g = game();
  const v = legalSettle(g, "p1", true)[0];
  eq(seen(g, later(g, (n) => void (at(n, v).building = { playerId: "p1", kind: "outpost" }))), [["outpost", "Tide builds an outpost", [v], undefined]]);
});
check("online: an outpost built and raised between two pushes is a stronghold", () => {
  const g = game();
  const v = legalSettle(g, "p1", true)[0];
  eq(seen(g, later(g, (n) => void (at(n, v).building = { playerId: "p1", kind: "stronghold" }), 2)), [["stronghold", "Tide raises a stronghold", [v], undefined]]);
});
check("online: one fortune has no target, and two are two changes", () => {
  const g = game();
  eq(seen(g, later(g, (n) => void (n.players[1].fortunes = 1))), [["fortune", "Tide buys a fortune", [], undefined]]);
  eq(seen(g, later(g, (n) => void (n.players[1].fortunes = 2), 2)), [["changes", "Tide makes 2 changes", [], 2]]);
});
check("online: the last push, with every hand open and no fortune counts, buys nothing", () => {
  // views.mjs sends `fortunes` only while the game runs.
  const g = game();
  eq(seen(g, later(g, (n) => {
    n.phase = "over";
    for (const p of n.players) delete p.fortunes;
  })), []);
});
check("online: the wayfarer line names the hex it went to", () => {
  const g = game((s) => void (s.robberHex = s.hexes.find((h) => h.pip === 5).id));
  const to = g.hexes.find((h) => h.pip === 9).id;
  eq(seen(g, later(g, (n) => void (n.robberHex = to))), [["wayfarer", "Tide moves the wayfarer to the 9", [to], undefined]]);
});

// ---- The feed that turns notes into lines ----
let time = 0;
function rig() {
  const out = [];
  const feed = createBotMomentFeed((m) => out.push(m), () => time);
  const push = (before, after, extra = {}) => feed.note({ deal: 1, before, after, first: false, ...extra });
  const ask = (tradeId, extra = {}) =>
    feed.note({ deal: 1, offer: { tradeId, from: "p1", fromName: "Tide (bot)", give: { wool: 1 }, want: { ore: 1 }, ...extra }, automated: null });
  return { out, feed, push, ask, texts: () => out.splice(0).map((m) => m.text) };
}
const freePaths = (g) => legalRoads(g, "p1", false);
const lay = (edgeId) => (n) => void (n.edges.find((e) => e.id === edgeId).path = "p1");
check("a line keeps the time it was captured, and an ask is ordered", () => {
  const r = rig();
  r.push(null, game(), { first: true });
  time = 4321;
  r.ask("t1");
  time = 0;
  eq(r.out.map((m) => [m.at, m.ordered, m.text]), [[4321, true, "Tide offers 1 Sheep for 1 Stone"]]);
});
check("an ask with an empty side says nothing for it", () => {
  const r = rig();
  r.push(null, game(), { first: true });
  r.ask("t1", { want: {} });
  r.ask("t2", { give: {} });
  eq(r.texts(), ["Tide offers 1 Sheep for nothing", "Tide offers nothing for 1 Stone"]);
});
check("a later feed's epochs come after an earlier feed's", () => {
  const a = rig(), b = rig();
  a.push(null, game(), { first: true });
  a.feed.reset();
  b.push(null, game(), { first: true });
  assert.ok(b.feed.epoch > a.feed.epoch, `${b.feed.epoch} is not after ${a.feed.epoch}`);
});
check("after a reset the next push is a silent baseline, even with a board before it", () => {
  const r = rig();
  const g = game();
  r.push(null, g, { first: true });
  r.feed.reset();
  const g1 = later(g, lay(freePaths(g)[0]));
  r.push(g, g1);
  eq(r.texts(), []);
  r.push(g1, later(g1, lay(freePaths(g1)[0])));
  eq(r.texts(), ["Tide lays a path"]);
});
check("an older practice commit makes no line", () => {
  const r = rig();
  const g = game();
  const note = (before, after, automated) => r.feed.note({ deal: 1, before, after, action: { type: "buyCard" }, actor: automated ? "p1" : "p0", automated });
  const g1 = later(g, () => {}), g2 = later(g1, () => {});
  note(g1, g2, false);
  note(g, g1, true);
  eq(r.texts(), []);
  note(g2, later(g2, () => {}), true);
  eq(r.texts(), ["Tide buys a fortune"]);
});
check("a rematch is a silent baseline even when its seq is higher", () => {
  const r = rig();
  const over = game((s) => void (s.phase = "over"));
  r.push(null, over, { first: true });
  r.push(over, later(over, (n) => {
    n.phase = "main";
    lay(freePaths(game())[0])(n);
  }));
  eq(r.texts(), []);
});
check("of 64 remembered asks the oldest goes first", () => {
  const r = rig();
  r.push(null, game(), { first: true });
  for (let i = 1; i <= 64; i++) r.ask(`t${i}`);
  r.out.length = 0;
  r.ask("t1");
  r.ask("t64");
  eq(r.texts(), [], "all 64 are remembered");
  r.ask("t65");
  eq(r.texts(), ["Tide offers 1 Sheep for 1 Stone"]);
  r.ask("t65");
  eq(r.texts(), [], "the newest is remembered too");
});
check("a listener that mounts mid-game tells the very next push", () => {
  const g = game();
  const out = [];
  const tap = { last: { deal: 1, before: null, after: g, first: false } };
  const { stop } = listenBotMoments((m) => out.push(m), tap);
  tap.on({ deal: 1, before: g, after: later(g, lay(freePaths(g)[0])), first: false });
  stop();
  eq(out.map((m) => m.text), ["Tide lays a path"]);
});

// ---- The host's envelopes ----
const envelope = (from, to, events, extra = {}) => ({ gameId: "g1", fromSeq: from, toSeq: to, complete: true, events, ...extra });
// A feed on its baseline `g`, then one push of `after` with `events`; returns the lines as [source, text].
function pushed(g, after, events, extra) {
  const r = rig();
  r.push(null, g, { first: true, feed: envelope(null, g.seq, [], { complete: false }) });
  r.push(g, after, { feed: envelope(g.seq, after.seq, events, extra) });
  return r.out.map((m) => [m.source, m.text]);
}
const HOST = "host-event";
// Two paths by p1 in one push: told from the host's events, or as one summary when the envelope is refused.
const refused = [["online-observation", "Tide makes 2 changes"]];
function twoPaths() {
  const g = game();
  const [a] = freePaths(g);
  const one = later(g, lay(a));
  const b = freePaths(one).find((e) => e !== a);
  return { g, a, b, after: later(one, lay(b)) };
}
check("control: a sound envelope tells each path", () => {
  const { g, a, b, after } = twoPaths();
  const base = { kind: "path", actorId: "p1" };
  eq(pushed(g, after, [{ ...base, seq: g.seq + 1, edgeId: a }, { ...base, seq: g.seq + 2, edgeId: b }]), [[HOST, "Tide lays a path"], [HOST, "Tide lays a path"]]);
});
check("an envelope with a path fortune on a missing edge is refused", () => {
  const { g, a, after } = twoPaths();
  eq(pushed(g, after, [{ kind: "pathFortune", actorId: "p1", seq: after.seq, edgeIds: [a, "e-nowhere"] }]), refused);
});
check("an envelope whose event has a key of another kind is refused", () => {
  const { g, after } = twoPaths();
  eq(pushed(g, after, [{ kind: "monopoly", actorId: "p1", seq: after.seq, resource: "grain", rate: 3 }]), refused);
});
check("an envelope for an older board than the one it came with is refused", () => {
  const { g, a, after } = twoPaths();
  eq(pushed(g, after, [{ kind: "path", actorId: "p1", seq: g.seq + 1, edgeId: a }], { toSeq: g.seq + 1 }), refused);
});
check("64 events are played and 65 are refused", () => {
  const buys = (n) => {
    const g = game();
    const after = later(g, (s) => void (s.players[1].fortunes = 2), 65);
    return pushed(g, after, Array.from({ length: n }, (_, i) => ({ kind: "fortune", actorId: "p1", seq: g.seq + 1 + i })));
  };
  eq(buys(64), Array(64).fill([HOST, "Tide buys a fortune"]));
  eq(buys(65), refused);
});
check("the host's wayfarer events may have no victim and no hex", () => {
  const g = game((s) => void (s.robberHex = s.hexes.find((h) => h.pip === 5).id));
  const hexId = g.hexes.find((h) => h.pip === 9).id;
  const after = later(g, () => {});
  const event = (e) => pushed(g, after, [{ actorId: "p1", seq: after.seq, victimId: null, ...e }]);
  eq(event({ kind: "wayfarer", hexId }), [[HOST, "Tide moves the wayfarer to the 9"]]);
  eq(event({ kind: "wayfarerFortune", hexId: null }), [[HOST, "Tide plays Wayfarer and musters"]]);
});
check("the same ask sent twice by the host is one line", () => {
  const r = rig();
  const g = game();
  r.push(null, g, { first: true, feed: envelope(null, g.seq, [], { complete: false }) });
  const feed = envelope(g.seq, g.seq, [{ kind: "ask", seq: g.seq, actorId: "p1", tradeId: "t1", give: { wool: 1 }, want: { ore: 1 } }]);
  r.push(g, g, { feed });
  r.push(g, g, { feed });
  eq(r.texts(), ["Tide offers 1 Sheep for 1 Stone"]);
});
check("a new game id, or a socket's first state, is a silent baseline", () => {
  const { g, a, after } = twoPaths();
  const events = [{ kind: "path", actorId: "p1", seq: after.seq, edgeId: a }];
  eq(pushed(g, after, events, { gameId: "g2" }), []);
  eq(pushed(g, after, [], { fromSeq: null, complete: false }), []);
});
check("after a stale board a summary still compares with the newest one", () => {
  const { g, a, b } = twoPaths();
  const g1 = later(g, lay(a));
  const g2 = later(g1, lay(b));
  const r = rig();
  r.push(null, g, { first: true, feed: envelope(null, g.seq, [], { complete: false }) });
  r.push(g, g1, { feed: envelope(g.seq, g1.seq, [{ kind: "path", actorId: "p1", seq: g1.seq, edgeId: a }]) });
  // The stale push puts the old board back in the store, so the next note's `before` is the old board.
  r.push(g1, g, { feed: envelope(g.seq - 1, g.seq, []) });
  r.out.length = 0;
  r.push(g, g2, { feed: envelope(g1.seq, g2.seq, [], { complete: false }) });
  eq(r.out.map((m) => [m.text, m.targets]), [["Tide lays a path", [b]]]);
});

// ---- The line queue ----
function lineRig() {
  let t = 0, n = 0, last = null;
  const timers = new Map();
  const queue = createBotMomentQueue((v) => (last = v), {
    now: () => t,
    after: (fn, ms) => (timers.set(++n, { due: t + ms, fn }), n),
    cancel: (id) => timers.delete(id),
  });
  const to = (at) => {
    for (;;) {
      const next = [...timers].filter(([, v]) => v.due <= at).sort((a, b) => a[1].due - b[1].due)[0];
      if (!next) break;
      timers.delete(next[0]);
      t = next[1].due;
      next[1].fn();
    }
    t = at;
  };
  let i = 0;
  const add = (actor, extra = {}) => {
    i++;
    queue.add({ id: `1-${i}`, epoch: 1, actor, at: t, source: "practice-action", kind: "path", text: `${actor} ${i}`, targets: [`e${i}`], ordered: true, ...extra });
  };
  // What the screen was last told, not what the queue holds.
  return { queue, to, add, screen: () => last };
}
check("lines by different bots show in the order they were made", () => {
  const r = lineRig();
  for (const actor of ["Mira", "Finn", "Jules", "Mira"]) r.add(actor);
  const shown = [];
  for (let k = 0; k < 4; k++) {
    r.to(k * LINE_MS + 1);
    shown.push(r.screen().shown.line.text);
  }
  eq(shown, ["Mira 1", "Finn 2", "Jules 3", "Mira 4"]);
});
check("a line carries its words, targets, seat and epoch to the screen", () => {
  const r = lineRig();
  r.add("Mira", { epoch: 7, targets: ["e1", "e2"] });
  eq(r.screen().shown.line, { id: "1-1", epoch: 7, actor: "Mira", text: "Mira 1", targets: ["e1", "e2"] });
});
check("an overflow line has no target, keeps its epoch and starts at all of its moves", () => {
  const r = lineRig();
  for (let k = 0; k < 6; k++) r.add("Mira", { epoch: 7 });
  r.add("Finn", { epoch: 7, kind: "changes", count: 4 });
  r.add("Mira", { epoch: 7, kind: "pathFortune", count: 2 });
  const more = r.screen().waiting.filter((l) => l.more !== undefined);
  eq(more.map((l) => [l.actor, l.epoch, l.targets, l.more]), [["Finn", 7, [], 4], ["Mira", 7, [], 1]], "a summary is four moves, a two-path fortune is one");
});
check("an overflow line that waits or shows does not use up one of the six", () => {
  const r = lineRig();
  for (let k = 0; k < 7; k++) r.add("Mira");
  const own = (actor) => r.screen().waiting.filter((l) => l.actor === actor).map((l) => l.more);
  // One of Mira's six has ended: five of hers and her overflow line are left, so Finn's move has a place.
  r.to(LINE_MS + 1);
  r.add("Finn");
  eq(own("Finn"), [undefined], "beside a waiting overflow line");
  // Six of hers, then her overflow line on screen with Finn's line behind it: five more fit.
  r.to(6 * LINE_MS + 1);
  eq(r.screen().shown.line.more, 1, "control: the overflow line is on screen");
  for (let k = 0; k < 5; k++) r.add("Jules");
  eq(own("Jules"), Array(5).fill(undefined), "beside a shown overflow line");
});
check("a reset takes the line off the screen and leaves the centre blocked", () => {
  const r = lineRig();
  r.add("Mira");
  r.queue.reset();
  eq(r.screen(), { shown: null, waiting: [] });
  r.queue.block(true);
  r.queue.reset();
  r.add("Mira");
  eq([r.screen().shown, r.screen().waiting.length], [null, 1]);
});
check("the game's own clock: a line starts now, lasts its time, and its timer is cancelled when it is cut short", () => {
  const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout, now: performance.now };
  const set = [], cleared = [];
  let start;
  try {
    // Each fake timer's id is its place in `set`: 1, then 2.
    globalThis.setTimeout = (fn, ms) => set.push(ms);
    globalThis.clearTimeout = (id) => cleared.push(id);
    performance.now = () => 777;
    const queue = createBotMomentQueue(() => {});
    const line = { epoch: 1, actor: "Mira", kind: "path", text: "Mira lays a path", targets: [] };
    queue.add({ ...line, id: "1-1" });
    start = queue.view().shown.at;
    queue.block(true);
    queue.block(false);
    queue.add({ ...line, id: "1-2" });
  } finally {
    globalThis.setTimeout = real.set;
    globalThis.clearTimeout = real.clear;
    performance.now = real.now;
  }
  eq([start, set, cleared], [777, [1250, 1250], [1]]);
});

console.log(`board-moments-gaps-prove: ${checks - failed.length} of ${checks} checks passed`);
if (failed.length) process.exit(1);
