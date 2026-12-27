// #3134: the host's limits for all its connections together (server/connection-limits.mjs), against real hosts:
// 1. past LOOSE_MAX connections without a seat, the oldest one of the address with the most is let go. Every new one gets in,
//    and an address with a single connection keeps it;
// 2. at that limit six friends on that same address sit down, start and are watched, and one drops and comes back;
// 3. a seat that sends faster than its pace is answered later, with no message lost, while its table mates are not slowed;
// 4. connections without a seat share their address's pace: a new player there still sits down at once, a seat there and
//    other addresses are not slowed. Waiting to be read, for many heartbeats long, closes no connection;
// 5. past UNSENT_MAX unsent bytes the connection with the most is let go, and only that one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { connectionLimits } from "./connection-limits.mjs";

const started = Date.now();
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-limits-"));
const hosts = [];
process.on("exit", () => {
  for (const h of hosts) h.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
setTimeout(() => {
  console.log("FAIL the proof ran past 100 s");
  process.exit(1);
}, 100_000).unref();

async function until(cond, what, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    assert(Date.now() < end, `timed out: ${what}`);
    await sleep(5);
  }
}

async function boot(env = {}) {
  const own = path.join(dir, String(hosts.length));
  const child = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: own, RESULTS_DIR: path.join(own, "results"), PROFILES_DIR: path.join(own, "profiles"), OPEN_CAP: "100", TURN_MS: "600000", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hosts.push(child);
  const host = { child, port: 0, stderr: "" };
  child.stderr.on("data", (d) => (host.stderr += d));
  child.stdout.on("data", (d) => (host.port ||= Number(String(d).match(/listening (\d+)/)?.[1] ?? 0)));
  await until(() => host.port, "the host listens");
  return host;
}

// `ip` is the address the tunnel reports for a player.
async function open(host, ip, first = null) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}`, { perMessageDeflate: false, headers: ip ? { "cf-connecting-ip": ip } : {} });
  const c = { ws, got: [], state: null, closed: false };
  ws.on("message", (data) => {
    const m = JSON.parse(data);
    c.got.push(m);
    if (m.type === "state") c.state = m;
    c.on?.(m);
  });
  ws.on("close", () => (c.closed = true));
  c.count = (type) => c.got.filter((m) => m.type === type).length;
  c.last = (type) => c.got.findLast((m) => m.type === type);
  c.send = (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  ws.on("error", () => {});
  if (first) c.send(first);
  return c;
}
async function hello(host, ip, fields) {
  const c = await open(host, ip, { type: "hello", proto: PROTO, caps: ["expanded"], ...fields });
  await until(() => c.last("welcome") || c.last("error") || c.closed, "welcome");
  assert(c.last("welcome"), `not seated: ${JSON.stringify(c.last("error"))}, closed ${c.closed}`);
  return c;
}
async function table(host, ip, seats) {
  const people = [await hello(host, ip, { name: "P0", variant: "expanded" })];
  const code = people[0].last("welcome").code;
  while (people.length < seats) people.push(await hello(host, ip, { name: `P${people.length}`, code }));
  return { people, code };
}
async function start(people) {
  for (const c of people) c.send({ type: "ready", value: true });
  await until(() => people[0].last("seats")?.seats.length === people.length && people[0].last("seats").seats.every((s) => s.ready), "every seat ready");
  people[0].send({ type: "start" });
  await until(() => people.every((c) => c.state), "the game starts");
}
const closed = (list) => list.filter((c) => c.closed).length;
const HOME = "203.0.113.7", AWAY = "198.51.100.4";

// --- 1 and 2. Connections without a seat ---------------------------------------------------------------------------------
{
  const host = await boot({ LOOSE_MAX: "12" });
  const lone = await open(host, AWAY);
  const many = [];
  for (let i = 0; i < 40; i++) many.push(await open(host, HOME, {}));
  await until(() => closed(many) === 29, "29 of the 40 are let go");
  assert(!lone.closed, "the address with one connection lost it");
  assert(many.every((c, i) => c.closed === i < 29), "not the oldest were let go");
  await until(() => many.slice(29).every((c) => c.got.length), "the ones that stay are answered");
  console.log("ok 1 LOOSE_MAX=12: 41 connections all got in, the oldest 29 of the busy address were let go, the other address kept its one");

  const { people, code } = await table(host, HOME, 6);
  await start(people);
  const watcher = await hello(host, HOME, { name: "W", code, watch: true });
  const secret = people[3].last("welcome").secret, you = people[3].last("welcome").you;
  for (let i = 0; i < 40; i++) many.push(await open(host, HOME));
  people[3].ws.terminate();
  await until(() => people[0].last("seats").seats.some((s) => s.away), "the seat is held");
  const [back] = await Promise.all([hello(host, HOME, { code, secret }), ...Array.from({ length: 8 }, () => open(host, HOME))]);
  assert.equal(back.last("welcome").you, you, "back in another seat");
  await until(() => back.state, "the state after coming back");
  assert.equal(closed([...people.filter((_, i) => i !== 3), watcher, back, lone]), 0, "a seat, the watcher or the other address was let go");
  assert.equal(host.stderr, "");
  console.log("ok 2 at that limit six friends on the busy address played, one was watching, and one dropped and came back to the same seat");
}

// --- 3 and 4. The pace of incoming messages ------------------------------------------------------------------------------
{
  const host = await boot({ PING_MS: "300" }); // every wait below is many heartbeats long
  const { people: [quick, mate, pinger, ponger], code } = await table(host, HOME, 4);
  let lines = 0;
  const probe = async (c) => {
    const text = `line ${++lines}`, t = Date.now(); // the table hears every seat's lines, so each has its own number
    c.send({ type: "chat", text });
    await until(() => c.got.some((m) => m.type === "chat" && m.text === text), "a chat line comes back");
    return Date.now() - t;
  };
  const before = quick.count("error"), t = Date.now();
  for (let i = 0; i < 800; i++) quick.send({});
  await until(() => quick.count("error") - before === 800, "all 800 are answered");
  const pong = new Promise((r) => quick.ws.once("pong", r));
  quick.ws.ping();
  let pongs = 0;
  pinger.ws.on("pong", () => pongs++);
  // Pings count too. They go in fifties: the ws library closes a connection with more than 60 waiting for an answer.
  const pings = (async () => {
    const t = Date.now();
    for (let sent = 50; sent <= 500; sent += 50) {
      for (let i = 0; i < 50; i++) pinger.ws.ping("p".repeat(125));
      await until(() => pongs === sent, "fifty pings are answered");
    }
    return Date.now() - t;
  })();
  for (let i = 0; i < 800; i++) ponger.ws.pong();
  const ponged = probe(ponger).then(async (ms) => ms + (await probe(ponger))); // the first may still be read at once
  const near = await probe(mate);
  await pong;
  const took = Date.now() - t;
  quick.send({});
  await until(() => quick.count("error") - before === 801, "the message after the wait is answered");
  assert(took > 3000, `the quick seat was not slowed: ${took} ms`);
  const slow = await pings;
  assert((await ponged) > 2500, "pongs were not counted");
  assert(slow > 1500, `pings were not counted: ${slow} ms`);
  assert(near < 1500, `its table mate waited ${near} ms`);
  assert.equal(closed([quick, mate, pinger, ponger]), 0);
  console.log(`ok 3 a seat sent 800 messages at once: all were answered, the next was read after ${took} ms, 500 pings took ${slow} ms; its table mate waited ${near} ms`);

  const loose = await Promise.all(Array.from({ length: 20 }, () => open(host, HOME)));
  const idle = await open(host, HOME);
  for (const c of loose) { // each in one write, so the host reads all of it before it can wait
    c.ws._socket.cork();
    for (let i = 0; i < 480; i++) c.send({});
    c.ws._socket.uncork();
  }
  await until(() => loose.every((c) => c.count("error") === 480), "every message without a seat is answered");
  idle.send({}); // the first message of a connection never waits
  await until(() => idle.got.length === 1, "a first message is answered");
  const t4 = Date.now();
  idle.send({});
  const far = await open(host, AWAY, {});
  for (let i = 0; i < 20; i++) far.send({});
  await until(() => far.got.length === 21, "another address is answered");
  const other = Date.now() - t4;
  await hello(host, HOME, { name: "Late", code });
  const seat = (await probe(mate)) + (await probe(mate)); // twice: a pace shows from the second message on
  const all = Date.now() - t4;
  assert.equal(idle.got.length, 1, "the address's shared pace did not hold its connection back");
  await until(() => idle.got.length === 2, "it is read again later");
  const held = Date.now() - t4;
  assert(held > 1000, `held only ${held} ms`);
  assert.equal(closed([quick, mate, far, idle, ...loose]), 0, "a connection was closed while it waited");
  assert.equal(host.stderr, "");
  console.log(`ok 4 20 connections without a seat used up their address's pace and waited ${held} ms; another address waited ${other} ms, a new player and a seat on the same one ${all} ms together (two messages from the seat ${seat} ms)`);
}

// --- 5. Unsent updates ---------------------------------------------------------------------------------------------------
{
  const fake = (bufferedAmount) => ({ OPEN: 1, readyState: 1, bufferedAmount, terminate() { this.readyState = 2; } });
  const all = [fake(0), fake(300), fake(900), fake(100), fake(500)];
  const pace = { burst: 1, rate: 1 };
  const limits = connectionLimits({ clients: new Set(all), held: () => true, looseMax: 1, unsentMax: 900, socketPace: pace, addressPace: pace, checkMs: 5 });
  await until(() => all[2].readyState === 2, "the largest is let go");
  await sleep(50);
  limits.stop();
  assert.deepEqual(all.map((c) => c.readyState), [1, 1, 2, 1, 1], "more than the largest was let go");

  // A connection is only excused from the heartbeat for as long as an address can have to wait.
  const quiet = { OPEN: 1, readyState: 1, bufferedAmount: 0, ipKey: HOME, isPaused: false, pause() { this.isPaused = true; }, resume() { this.isPaused = false; }, terminate() {} };
  const short = connectionLimits({ clients: new Set([quiet]), held: () => true, looseMax: 1, unsentMax: 1, socketPace: { burst: 1, rate: 1 }, addressPace: { ...pace, longest: 0.1 } });
  short.admit(quiet);
  short.heard(quiet, 1000);
  assert(quiet.isPaused && short.waiting(quiet), "a waiting connection is not excused");
  await sleep(200);
  assert(quiet.isPaused && !short.waiting(quiet), "excused for longer than an address can wait");
  short.stop();
  // Read again, it is alive until the next heartbeat, whatever it missed.
  const next = { ...quiet, isPaused: false, alive: false };
  const quick = connectionLimits({ clients: new Set([next]), held: () => true, looseMax: 1, unsentMax: 1, socketPace: { burst: 1, rate: 10_000 }, addressPace: pace });
  quick.admit(next);
  quick.heard(next, 1000);
  assert(next.isPaused && !next.alive);
  await until(() => !next.isPaused, "it is read again");
  assert(next.alive, "its heartbeat did not start afresh");
  quick.stop();

  const host = await boot({ UNSENT_MAX: String(128 * 1024), SEND_BACKLOG_MAX: String(2 ** 30), PING_MS: "600000", ACT_CAP: "1000000", ACT_RATE: "1000000" });
  const { people, code } = await table(host, null, 6);
  await start(people);
  const [reads, stuck] = [await hello(host, null, { name: "R", code, watch: true }), await hello(host, null, { name: "S", code, watch: true })];
  await until(() => people[0].last("seats").watching === 2, "two watchers");
  stuck.ws._socket.pause();
  let cid = 0;
  for (const c of people) {
    let acted = -1;
    c.on = (m) => {
      if (m.type !== "state") return;
      const g = m.game;
      if (g.phase === "over") { if (c === people[0]) c.send({ type: "again" }); acted = -1; return; }
      const mine = g.phase === "discard" ? g.discardNeeded?.[m.you] : g.current === m.you;
      if (!mine || acted === g.seq) return;
      acted = g.seq;
      c.send({ ...m.actionStamp, cid: `l-${cid++}`, ...intent(chooseBotAction(g, m.you)) });
    };
    c.on(c.state);
  }
  await until(() => people[0].last("seats").watching === 1, "the watcher that stopped reading is let go", 40_000);
  assert.equal(closed([...people, reads]), 0, "a client that reads was let go");
  assert.equal(host.stderr, "");
  console.log("ok 5 the connection with the most unsent bytes is let go first, and no more than needed; every client that reads stays");
}

function intent(a) {
  switch (a.type) {
    case "setupSettle":
    case "buildOutpost": return { type: "place", kind: "outpost", id: a.vertexId };
    case "buildStronghold": return { type: "place", kind: "stronghold", id: a.vertexId };
    case "setupRoad":
    case "buildPath": return { type: "place", kind: "path", id: a.edgeId };
    case "moveRobber": return { ...a, type: "rob" };
    case "discard": return { type: "discard", cards: a.resources };
    case "buyCard": return { type: "buy" };
    case "bankTrade": return { type: "tradeBank", give: a.give, take: a.want };
    case "endTurn": return { type: "pass" };
    case "roll": return a;
    default: return { ...a, type: "play", card: a.type.slice(4).toLowerCase(), ids: a.edgeIds };
  }
}
console.log(`connection-limits-prove passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(0);
