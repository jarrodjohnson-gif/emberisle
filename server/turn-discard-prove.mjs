// #3108: the player on turn may discard from a slightly older table, when only other players' discards came in between.
// Raw sockets against the real host, which rolls a seven every time. Each case plays its own saved table.
//   1. Two seats owe: the other's discard lands first, then the player on turn's, made on the older table. Both count once,
//      and the second one sent again is refused, with its own cid and with a new one.
//   2. Three seats owe, all made on the same table, in all six orders.
//   3. The rules still check the goods and the amount of a discard made on an older table.
//   4. Refused as stale: a discard made before the roll, one from the seat's discard phase a turn earlier in the same round,
//      one from the round before, one from an old connection, one older than this connection, and a broken table number.
//   5. Every other move by the player on turn still needs the newest table, in the discard, wayfarer and main phases.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";

const STALE = "The table has updated. Please try again.";
const HELD = { p0: "ore", p1: "timber", p2: "wool" };
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-turn-discard-"));
const clients = [];

// p0 is about to roll. `goods` is how many of its own good each seat holds.
function table(code, goods) {
  let g = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0, seed: 11 });
  while (g.phase !== "roll") {
    const result = applyAction(g, g.current, chooseBotAction(g, g.current));
    assert.ifError(result.error);
    g = result.state;
  }
  g.players.sort((a, b) => a.id.localeCompare(b.id));
  Object.assign(g, { current: "p0", turn: 7, seq: 50 });
  for (const p of g.players) p.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, [HELD[p.id]]: goods[p.id] ?? 0 };
  for (const r of RESOURCES) g.bank[r] = 19 - g.players.reduce((n, p) => n + p.resources[r], 0);
  const seats = g.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game: g, seats, shape: 2, savedAt: Date.now() }));
}

const ORDERS = [["p0", "p1", "p2"], ["p0", "p2", "p1"], ["p1", "p0", "p2"], ["p2", "p0", "p1"], ["p1", "p2", "p0"], ["p2", "p1", "p0"]];
const LETTERS = "ABCDEF";
table("TWAA", { p0: 8, p1: 8 });
ORDERS.forEach((_, i) => table(`THA${LETTERS[i]}`, { p0: 8, p1: 8, p2: 8 }));
table("RUAA", { p0: 8, p1: 8, p2: 8 });
table("PRAA", { p0: 8, p1: 8, p2: 8 });
table("SRAA", { p1: 16 });
table("CNAA", { p0: 8, p1: 8, p2: 8 });
table("MVAA", { p0: 12, p1: 8 });

// The rules roll through crypto.getRandomValues, one number a die: 3 and 4 in turn, always a seven.
const SEVENS = `data:text/javascript,${encodeURIComponent("let n = 0; const own = crypto.getRandomValues.bind(crypto); crypto.getRandomValues = (b) => (b instanceof Uint32Array && b.length === 1 ? ((b[0] = 2 + (n++ % 2)), b) : own(b));")}`;
const host = spawn(process.execPath, ["--import", "./register.mjs", "--import", SEVENS, "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: `${dir}/profiles`, RESULTS_DIR: `${dir}/results`, ACT_CAP: "1000", ACT_RATE: "1000", GRACE_MS: "600000", HOLD_MS: "600000", TURN_MS: "600000" },
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
host.stderr.on("data", (d) => { stderr += d; });
process.on("exit", () => { host.kill(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const port = await new Promise((resolve, reject) => {
  host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
  host.on("exit", (c) => reject(new Error(`host exited ${c}: ${stderr}`)));
});

async function seat(code, pid) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const c = { pid, state: null, inbox: [], changed: null };
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === "state") c.state = msg;
    c.inbox.push(msg);
    c.changed?.();
  });
  // Until `test()` gives something, reading what has arrived.
  c.until = async (what, test) => {
    const end = Date.now() + 5000;
    for (let got; ; ) {
      if ((got = test())) return got;
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timed out: ${code}/${pid} ${what}: ${stderr}`)), Math.max(1, end - Date.now()));
        c.changed = () => { clearTimeout(t); c.changed = null; resolve(); };
      });
    }
  };
  c.send = (msg) => ws.send(JSON.stringify(msg));
  // A move made on the table this seat sees now, to be sent whenever the case wants it to land.
  c.make = (msg) => ({ ...msg, ...c.state.actionStamp, cid: randomUUID() });
  c.discard = (n) => c.make({ type: "discard", cards: { [HELD[pid]]: n } });
  c.held = () => c.state.game.players.find((p) => p.id === pid).resources[HELD[pid]];
  // Sends `msg` and returns the host's answer: the refusal's text, or null once a newer table has come.
  c.answer = async (msg) => {
    const { seq } = c.state.game;
    c.inbox.length = 0;
    c.send(msg);
    const reply = await c.until(`an answer to ${msg.type}`, () => c.inbox.find((m) => m.type === "error" || (m.type === "state" && m.game.seq > seq)));
    return reply.type === "error" ? reply.message : null;
  };
  c.drop = () => new Promise((resolve) => { ws.once("close", resolve); ws.close(); });
  c.end = () => ws.terminate();
  clients.push(c);
  await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  c.send({ type: "hello", code, secret: `${code}-${pid}` });
  await c.until("the first table", () => c.state);
  return c;
}
async function sit(code) {
  const seats = {};
  for (const pid of ["p0", "p1", "p2"]) seats[pid] = await seat(code, pid);
  const all = Object.values(seats);
  const { p0 } = seats;
  // Every seat has the table numbered `seq`.
  seats.level = (seq) => Promise.all(all.map((c) => c.until(`table ${seq}`, () => c.state.game.seq === seq)));
  seats.accept = async (c, msg, label) => {
    const { seq } = c.state.game;
    assert.equal(await c.answer(msg), null, label);
    await seats.level(seq + 1);
  };
  // Refused as stale, and the table and the hands are as they were.
  seats.stale = async (c, msg, label) => {
    const before = c.state.game;
    assert.equal(await c.answer(msg), STALE, label);
    await c.until("the fresh table", () => c.inbox.some((m) => m.type === "state"));
    assert.deepEqual(c.state.game, before, `${label}: nothing changed`);
  };
  seats.roll = async (c = p0) => {
    await seats.accept(c, c.make({ type: "roll" }), "the roll");
    assert.equal(c.state.game.phase, "discard", "a seven, and somebody owes a discard");
  };
  return seats;
}

try {
  {
    const t = await sit("TWAA");
    await t.roll();
    assert.deepEqual(t.p0.state.game.discardNeeded, { p0: 4, p1: 4 });
    const mine = t.p0.discard(4);
    const again = t.p0.discard(4);
    await t.accept(t.p1, t.p1.discard(4), "the other player's discard");
    assert.equal(mine.baseSeq, t.p0.state.game.seq - 1, "made on the older table");
    await t.accept(t.p0, mine, "the player on turn's discard, made on the older table");
    assert.deepEqual([t.p0.held(), t.p1.held()], [4, 4], "each gave up four, once");
    assert.equal(t.p0.state.game.phase, "robber");
    await t.stale(t.p0, mine, "the same discard sent twice");
    await t.stale(t.p0, again, "a second discard from the same table");
    assert.equal(t.p0.held(), 4);
    console.log("ok two owe: the other's discard first, then the player on turn's from the older table; each counts once");
  }

  for (const [i, order] of ORDERS.entries()) {
    const t = await sit(`THA${LETTERS[i]}`);
    await t.roll();
    const made = Object.fromEntries(order.map((pid) => [pid, t[pid].discard(4)]));
    for (const pid of order) await t.accept(t[pid], made[pid], `${pid} in order ${order}`);
    assert.deepEqual(order.map((pid) => t[pid].held()), [4, 4, 4], `each gave up four, once: ${order}`);
    assert.equal(t.p0.state.game.phase, "robber");
    for (const pid of order) await t.stale(t[pid], made[pid], `${pid} sent twice in order ${order}`);
    console.log(`ok three owe, order ${order.join(" ")}: all accepted once`);
  }

  {
    const t = await sit("RUAA");
    await t.roll();
    const [three, wrong, right] = [t.p0.discard(3), t.p0.make({ type: "discard", cards: { clay: 4 } }), t.p0.discard(4)];
    await t.accept(t.p1, t.p1.discard(4), "p1's discard");
    assert.equal(await t.p0.answer(three), "Discard exactly 4.");
    assert.equal(await t.p0.answer(wrong), "Not enough cards.");
    await t.accept(t.p0, right, "the right discard, two tables on");
    console.log("ok the rules still check the goods and the amount");
  }

  {
    const t = await sit("PRAA");
    const early = t.p0.discard(4);
    await t.roll();
    await t.stale(t.p0, early, "a discard made before the roll");
    await t.accept(t.p1, t.p1.discard(4), "p1's discard");
    await t.stale(t.p0, early, "a discard made before the roll, after another player's");
    const now = t.p0.discard(4);
    await t.stale(t.p0, { ...now, turn: now.turn - 1 }, "a discard from the round before");
    for (const baseSeq of [now.baseSeq + 1, String(now.baseSeq), now.baseSeq - 0.5, -1, null]) await t.stale(t.p0, { ...now, baseSeq }, `table number ${JSON.stringify(baseSeq)}`);
    await t.accept(t.p0, now, "a discard made now");
    console.log("ok refused: made before the roll, in the round before, or with a broken table number");
  }

  // p1 owes on p0's seven and again on its own, in the same round. `turn` is the same number both times.
  {
    const t = await sit("SRAA");
    await t.roll();
    const old = t.p1.discard(4);
    await t.accept(t.p1, t.p1.discard(8), "p1's discard on p0's turn");
    const { legal } = t.p0.state;
    const hexId = legal.wayfarer.find((h) => !legal.steal[h]?.length);
    await t.accept(t.p0, t.p0.make({ type: "rob", hexId }), "p0 moves the wayfarer");
    await t.accept(t.p0, t.p0.make({ type: "pass" }), "p0 ends the turn");
    await t.roll(t.p1);
    assert.deepEqual([t.p1.state.game.current, t.p1.state.actionStamp.turn, t.p1.state.game.discardNeeded], ["p1", old.turn, { p1: 4 }]);
    await t.stale(t.p1, old, "a discard from the turn before");
    await t.accept(t.p1, t.p1.discard(4), "a discard made now");
    console.log("ok refused: made in the turn before, in the same round");
  }

  {
    const t = await sit("CNAA");
    await t.roll();
    const old = t.p0.discard(4);
    await t.p0.drop();
    assert.equal(await t.p1.answer(t.p1.discard(4)), null, "p1's discard");
    t.p0 = await seat("CNAA", "p0");
    assert.equal(t.p0.state.game.seq, old.baseSeq + 1);
    await t.stale(t.p0, old, "a discard from an old connection");
    await t.stale(t.p0, { ...old, ...t.p0.state.actionStamp, baseSeq: old.baseSeq }, "a table this connection was never given");
    const now = t.p0.discard(4);
    assert.equal(await t.p2.answer(t.p2.discard(4)), null);
    assert.equal(await t.p0.answer(now), null, "made on this connection's first table");
    assert.equal(t.p0.held(), 4);
    console.log("ok refused: from an old connection, or older than this one");
  }

  {
    const t = await sit("MVAA");
    await t.roll();
    const make = () => [
      { type: "roll" }, { type: "pass" }, { type: "buy" }, { type: "tradeBank", give: "ore", take: "clay" },
      { type: "rob", hexId: t.p0.state.game.hexes.find((h) => h.id !== t.p0.state.game.robberHex).id },
      { type: "place", kind: "path", id: t.p0.state.game.edges[0].id }, { type: "play", card: "knight" }, { type: "tradeAsk", give: { ore: 1 }, want: { clay: 1 } },
    ].map(t.p0.make);
    const inDiscard = make();
    const own = t.p0.discard(6);
    await t.accept(t.p1, t.p1.discard(4), "p1's discard");
    for (const m of inDiscard) await t.stale(t.p0, m, `${m.type} from an older table, discard phase`);
    await t.accept(t.p0, own, "the discard itself, from that same older table");
    for (const m of inDiscard) await t.stale(t.p0, m, `${m.type} from an older table, wayfarer phase`);
    const inRobber = make();
    const { legal } = t.p0.state;
    await t.accept(t.p0, t.p0.make({ type: "rob", hexId: legal.wayfarer.find((h) => !legal.steal[h]?.length) }), "the wayfarer moves");
    assert.equal(t.p0.state.game.phase, "main");
    for (const m of [...inRobber, own]) await t.stale(t.p0, m, `${m.type} from an older table, main phase`);
    console.log("ok refused: every other move by the player on turn made on an older table");
  }
  console.log("turn-discard prove ok");
} finally {
  for (const c of clients) c.end();
  host.kill();
}
