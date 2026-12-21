// Three sockets prove the ask-the-table trade (tradeAsk / tradeAnswer) against host.mjs (#217):
// a "No" is shown to the whole table, a "Yes" moves goods, and a pass closes the offer.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

// Rooms go to a temp folder, dropped on exit, so the real host never restores this proof's tables (#207).
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
process.on("exit", () => rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: { ...process.env, PORT: "0", ACT_RATE: "1000", ACT_CAP: "1000", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
});
process.on("exit", () => host.kill("SIGKILL"));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const port = await new Promise((resolve, reject) => {
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  });
  host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
});

function fail(why, extra) {
  console.log("FAIL", why, extra ?? "");
  host.kill("SIGKILL");
  process.exit(1);
}

function client(name, color) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const c = { name, color, ws, inbox: [], waiters: [], state: null };
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === "state") c.state = msg;
    c.inbox.push(msg);
    for (const w of c.waiters.splice(0)) w();
  });
  c.send = (msg) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: crypto.randomUUID(), ...msg }));
  c.next = async (type) => {
    for (;;) {
      const i = c.inbox.findIndex((m) => m.type === type || (type === "any" && m.type !== "log"));
      if (i >= 0) return c.inbox.splice(i, 1)[0];
      await new Promise((res, rej) => {
        c.waiters.push(res);
        setTimeout(() => rej(new Error(`${name} waited for ${type}`)), 3000);
      }).catch((e) => fail(e.message));
    }
  };
  c.has = (type) => c.inbox.some((m) => m.type === type);
  c.open = new Promise((res) => ws.on("open", res));
  return c;
}

const all = [client("Ember", "#e23d2e"), client("Tide", "#2d6ee8"), client("Pine", "#8a4fd3")];
await Promise.all(all.map((c) => c.open));
all[0].send({ type: "hello", name: "Ember", color: all[0].color });
const { code } = await all[0].next("welcome");
for (const c of all.slice(1)) {
  c.send({ type: "hello", code, name: c.name, color: c.color });
  await c.next("welcome");
}
for (const c of all) c.send({ type: "ready", value: true });
// Start only once the host has published all three ready flags; a fixed sleep let "start" race a slow "ready" (rejected, so no state ever came).
while (!(await all[0].next("seats")).seats.every((s) => s.ready));
all[0].send({ type: "start" });
await Promise.all(all.map((c) => c.next("state")));

const whoActs = () => all.find((c) => c.state.legal.outpost.length || c.state.legal.path.length || c.state.legal.wayfarer.length || c.state.legal.actions.length || c.state.legal.discard > 0);

async function step(c, msg) {
  const seq = c.state.game.seq;
  c.send(msg);
  for (;;) {
    const m = await c.next("any");
    if (m.type === "error") fail(`${c.name} ${JSON.stringify(msg)}`, m.message);
    if (m.type === "state" && m.game.seq !== seq) break;
  }
  await Promise.all(all.filter((o) => o !== c).map((o) => o.next("state")));
}

const me = (c) => c.state.game.players.find((p) => p.id === c.state.you);
const RES = ["timber", "clay", "wool", "grain", "ore"];
let pair = null;

// One move for the seat `c` that acts: setup pieces, rolls, discards and the robber; anything else passes.
async function move(c) {
  const { legal, game } = c.state;
  if (game.phase === "setupSettle") await step(c, { type: "place", kind: "outpost", id: legal.outpost[0] });
  else if (game.phase === "setupRoad") await step(c, { type: "place", kind: "path", id: legal.path[0] });
  else if (game.phase === "roll" || game.phase === "rollOff") await step(c, { type: "roll" });
  else if (legal.discard > 0) {
    let left = legal.discard;
    const cards = {};
    for (const [r, n] of Object.entries(me(c).resources)) {
      const k = Math.min(n, left);
      if (k) cards[r] = k;
      left -= k;
    }
    await step(c, { type: "discard", cards });
  } else if (game.phase === "robber") {
    const hexId = legal.wayfarer.find((h) => !legal.steal[h]) ?? legal.wayfarer[0];
    await step(c, { type: "rob", hexId, stealFrom: legal.steal[hexId]?.[0] ?? null });
  } else await step(c, { type: "pass" });
}

// Play setup, then turns, until the player to move in `main` holds a card another seat can match.
for (let guard = 0; guard < 400 && !pair; guard++) {
  const c = whoActs();
  if (c.state.game.phase === "main") {
    const mine = me(c).resources;
    const others = all.filter((o) => o !== c);
    for (const give of RES.filter((r) => mine[r] >= 1)) {
      for (const taker of others) {
        const want = RES.find((r) => r !== give && me(taker).resources[r] >= 1);
        if (want) pair ??= { asker: c, taker, bystander: others.find((o) => o !== taker), give, want };
      }
    }
  }
  if (!pair) await move(c);
}
if (!pair) fail("never reached a main turn with a tradeable pair");
const { asker, taker, bystander, give, want } = pair;
const A = asker, B = bystander, C = taker;
console.log(`asker ${A.name} gives ${give}, wants ${want}; ${B.name} declines, ${C.name} accepts`);

const hand = (c) => ({ ...me(c).resources });
const goods = (c, of) => {
  const p = c.state.game.players.find((x) => x.id === of.state.you);
  return p.goods ?? RES.reduce((n, r) => n + p.resources[r], 0);
};
const settle = () => new Promise((r) => setTimeout(r, 150));
async function fresh() {
  await settle();
  for (const c of all) while (c.inbox.length) c.inbox.pop();
}
// After the swap in step 2 the asker holds one `want` for sure, so later asks give that.
const offer = async (g = give, w = want) => {
  A.send({ type: "tradeAsk", give: { [g]: 1 }, want: { [w]: 1 } });
  const o = await Promise.all(all.map((c) => c.next("tradeOffer")));
  return o[0].tradeId;
};

// 1. B says no: the whole table hears it, the offer stays open for C.
await fresh();
let tradeId = await offer();
B.send({ type: "tradeAnswer", tradeId, yes: false });
for (const c of all) {
  const d = await c.next("tradeDeclined");
  if (d.tradeId !== tradeId || d.by !== B.state.you || d.name !== B.name) fail(`${c.name} decline payload`, d);
}
await settle();
for (const c of all) if (c.has("tradeClosed")) fail(`${c.name} saw tradeClosed while C could still answer`);

// 2. C says yes: both hands change in every seat's next state.
const [a0, c0] = [hand(A), hand(C)];
const [aGoods, cGoods] = [goods(B, A), goods(B, C)];
C.send({ type: "tradeAnswer", tradeId, yes: true });
for (const c of all) {
  const closed = await c.next("tradeClosed");
  if (closed.taker !== C.state.you) fail(`${c.name} tradeClosed taker`, closed);
  await c.next("state");
}
const a1 = hand(A), c1 = hand(C);
if (a1[give] !== a0[give] - 1 || a1[want] !== a0[want] + 1) fail("asker hand", [a0, a1]);
if (c1[give] !== c0[give] + 1 || c1[want] !== c0[want] - 1) fail("taker hand", [c0, c1]);
const total = (h) => RES.reduce((n, r) => n + h[r], 0);
for (const c of all) {
  for (const p of c.state.game.players) {
    if (p.id === c.state.you) continue;
    if ("resources" in p) fail(`${c.name} sees ${p.name}'s hand`);
  }
  if (goods(c, A) !== total(a1) || goods(c, C) !== total(c1)) fail(`${c.name} goods counts`, [goods(c, A), goods(c, C)]);
}
if (goods(B, A) !== aGoods || goods(B, C) !== cGoods) fail("a 1-for-1 swap changed a hand size");
const exchange = A.state.game.log.findLast((line) => / traded .+ to .+ for .+\.$/.test(line));
if (!exchange) fail("accepted trade has no canonical goods event", A.state.game.log.slice(-4));
for (const c of all) {
  if (c.state.game.log.filter((line) => line === exchange).length !== 1) fail(`${c.name} accepted trade persists exactly once`);
  if (c.inbox.filter((m) => m.type === "log" && m.text === exchange).length !== 1) fail(`${c.name} accepted trade broadcasts exactly once`, c.inbox);
}
console.log("decline reached all three seats; yes swapped both hands in every seat's next state");

// 3. A bad ask is refused to the asker alone; nobody is offered anything.
await fresh();
const bad = [
  [{ [want]: me(A).resources[want] + 1 }, { [give]: 1 }, "You lack those goods."],
  [{}, {}, "Offer something."],
  [[1], { [give]: 1 }, "Bad trade."],
  [{ [want]: 1 }, { gold: 1 }, "Bad trade."],
];
for (const [g, w, message] of bad) {
  A.send({ type: "tradeAsk", give: g, want: w });
  const e = await A.next("error");
  if (e.message !== message) fail(`ask ${JSON.stringify([g, w])} error`, e.message);
}
await settle();
for (const c of all) if (c.has("tradeOffer")) fail(`${c.name} was offered a bad trade`);
console.log("bad asks refused to the asker alone: lack, empty, array bag, unknown resource");

// 4. A second ask replaces the first: every seat hears tradeClosed for the first id before the new tradeOffer.
await fresh();
tradeId = await offer(want, give);
await fresh();
A.send({ type: "tradeAsk", give: { [want]: 1 }, want: { [give]: 1 } });
for (const c of all) {
  await settle();
  const types = c.inbox.filter((m) => m.type === "tradeClosed" || m.type === "tradeOffer").map((m) => m.type);
  if (types.join() !== "tradeClosed,tradeOffer") fail(`${c.name} replace order`, types);
  if (c.inbox.find((m) => m.type === "tradeClosed").tradeId !== tradeId) fail(`${c.name} closed the wrong id`);
}
console.log("a replaced offer sent tradeClosed before the new tradeOffer to all three seats");

// 4b. A replacing ask in the same seq gets its own id, so a late yes to the first terms is refused and no goods move (#264).
await fresh();
const firstId = await offer(want, give);
await offer(want, give);
await fresh();
const [aStale, cStale, seqStale] = [hand(A), hand(C), A.state.game.seq];
C.send({ type: "tradeAnswer", tradeId: firstId, yes: true });
const stale = await C.next("error");
if (stale.message !== "Offer is gone.") fail("stale yes message", stale.message);
await settle();
if (C.has("state") || A.has("state") || A.has("tradeClosed")) fail("stale yes moved the table or closed the new offer");
if (JSON.stringify(hand(A)) !== JSON.stringify(aStale) || JSON.stringify(hand(C)) !== JSON.stringify(cStale) || A.state.game.seq !== seqStale) {
  fail("stale yes moved goods");
}
console.log("a stale yes to the replaced offer got:", stale.message, "- no goods moved");

// 5. A asks again, then passes: everyone hears tradeClosed, and a late yes changes nothing.
await fresh();
tradeId = await offer(want, give);
// The ask replaced step 4's open offer, whose tradeClosed came first; only the pass's counts here.
for (const c of all) c.inbox = c.inbox.filter((m) => m.type !== "tradeClosed");
const seq = A.state.game.seq;
A.send({ type: "pass" });
for (const c of all) {
  const closed = await c.next("tradeClosed");
  if (closed.tradeId !== tradeId || closed.taker) fail(`${c.name} tradeClosed after pass`, closed);
}
await Promise.all(all.map((c) => c.next("state")));
const [bBefore, aBefore] = [hand(B), hand(A)];
const seqAfter = B.state.game.seq;
if (seqAfter === seq) fail("pass did not advance the game");
B.send({ type: "tradeAnswer", tradeId, yes: true });
const err = await B.next("error");
if (err.message !== "Offer is gone.") fail("late yes message", err.message);
await settle();
if (B.has("state") || A.has("state")) fail("late yes pushed a state");
if (JSON.stringify(hand(B)) !== JSON.stringify(bBefore) || JSON.stringify(hand(A)) !== JSON.stringify(aBefore) || B.state.game.seq !== seqAfter) {
  fail("late yes changed the table");
}
console.log("pass closed the offer for all three seats; late yes got:", err.message);

// 6. The asker offers all of one resource, then bank-trades it away (#370): the offer closes for every seat with a
// log line, a late yes gets "Offer is gone.", and no seat is told it lacks goods that the asker spent.
let spender = null;
let spent = null;
for (let guard = 0; guard < 400 && !spender; guard++) {
  const c = whoActs();
  spent = c.state.game.phase === "main" && RES.find((r) => me(c).resources[r] >= 4);
  if (spent) spender = c;
  else await move(c);
}
if (!spender) fail("never reached a main turn with four of one resource");
for (const c of all) c.inbox = [];
const late = all.find((c) => c !== spender);
const take = RES.find((r) => r !== spent && spender.state.game.bank[r] > 0);
spender.send({ type: "tradeAsk", give: { [spent]: me(spender).resources[spent] }, want: { [take]: 1 } });
const spentId = (await Promise.all(all.map((c) => c.next("tradeOffer"))))[0].tradeId;
spender.send({ type: "tradeBank", give: spent, want: take });
for (const c of all) {
  const closed = await c.next("tradeClosed");
  if (closed.tradeId !== spentId || closed.taker) fail(`${c.name} tradeClosed after the spend`, closed);
  while (!(await c.next("log")).text.includes("withdrawn"));
  await c.next("state");
}
late.send({ type: "tradeAnswer", tradeId: spentId, yes: true });
const gone = await late.next("error");
if (gone.message !== "Offer is gone.") fail(`${late.name} late yes after the spend`, gone.message);
for (const c of all) if (c.inbox.some((m) => m.type === "error")) fail(`${c.name} got an error`, c.inbox.filter((m) => m.type === "error"));
console.log(`${spender.name} offered its ${spent} and bank-traded it away: all three seats got tradeClosed and the log line; late yes got:`, gone.message);

host.kill("SIGKILL");
console.log("trade table prove ok");
process.exit(0);
