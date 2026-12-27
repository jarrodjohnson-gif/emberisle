// #3089: the host packs the `state` updates it sends (WebSocket permessage-deflate). This proof reads the raw frames, so it
// sees which ones carry the compression bit:
// 1. a whole game at 4 and at 6 seats: a packed and a plain watcher get the same states, byte for byte, up to the final one,
//    and the packed watcher's socket, like a packed seat's, carries at least 70% fewer bytes. Only `state` frames are packed;
// 2. every message with a secret arrives plain: a seat's `welcome`, a new profile's credential and its recovery code;
// 3. a packed message that unpacks past 16 KB closes its own socket (1009) and garbage closes it (1007); the host plays on;
// 4. a client that offers no compression, or an offer the host does not know, is served plain and never refused;
// 5. past DEFLATE_MAX sockets the next one is served plain, and a closed socket gives its place back;
// 6. a packed seat that stops reading is cut although its unsent bytes stay far under SEND_BACKLOG_MAX.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateRawSync } from "node:zlib";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { PROTO } from "../src/lib/net/proto.ts";

const started = Date.now();
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-deflate-"));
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
    await sleep(10);
  }
}

async function boot(env = {}) {
  const own = path.join(dir, String(hosts.length));
  const child = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env, PORT: "0", ROOMS_DIR: own, RESULTS_DIR: path.join(own, "results"), PROFILES_DIR: path.join(own, "profiles"), PROFILES_DEV: "1",
      ACT_CAP: "1000000", ACT_RATE: "1000000", OPEN_CAP: "1000", TURN_MS: "600000", ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hosts.push(child);
  const host = { child, port: 0, stderr: "" };
  child.stderr.on("data", (d) => (host.stderr += d));
  child.stdout.on("data", (d) => (host.port ||= Number(String(d).match(/listening (\d+)/)?.[1] ?? 0)));
  await until(() => host.port, "the host listens");
  return host;
}

// Reads the host's frames off the socket itself. Server frames are unmasked and the host never splits a message.
function tap(socket, frames) {
  let buf = Buffer.alloc(0);
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      let len = buf[1] & 127, at = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (buf.length < at + len) return;
      if ((buf[0] & 15) === 1) frames.push({ packed: Boolean(buf[0] & 64), body: buf.subarray(at, at + len) });
      buf = buf.subarray(at + len);
    }
  });
}

async function open(host, deflate, headers = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}`, { perMessageDeflate: deflate, headers });
  const c = { ws, frames: [], raw: [], got: [], state: null, closed: null };
  ws.on("upgrade", (res) => tap(res.socket, c.frames));
  ws.on("message", (data) => {
    const m = JSON.parse(data);
    c.raw.push(String(data));
    c.got.push(m);
    if (m.type === "state") c.state = m;
    c.on?.(m);
  });
  ws.on("close", (code) => (c.closed = code));
  c.last = (type) => c.got.findLast((m) => m.type === type);
  c.send = (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m));
  await new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
  ws.on("error", () => {});
  return c;
}
async function hello(host, deflate, fields) {
  const c = await open(host, deflate);
  c.send({ type: "hello", proto: PROTO, caps: ["expanded"], ...fields });
  await until(() => c.last("welcome") || c.last("error"), "welcome");
  assert(c.last("welcome"), JSON.stringify(c.last("error")));
  return c;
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
let cid = 0;
// Every seat is played from its own view with the bot's choice, so the game runs as fast as the host answers.
function autopilot(c) {
  let acted = -1;
  c.on = (m) => {
    if (m.type !== "state") return;
    const g = m.game;
    const mine = g.phase === "discard" ? g.discardNeeded?.[m.you] : g.current === m.you;
    if (g.phase === "over" || !mine || acted === g.seq) return;
    acted = g.seq;
    c.send({ ...m.actionStamp, cid: `d-${cid++}`, ...intent(chooseBotAction(g, m.you)) });
  };
}

// One started table. Seat 0 packs, the other seats are plain.
async function table(host, seats, play = true) {
  const people = [await hello(host, true, { name: "P0", ...(seats > 4 ? { variant: "expanded" } : {}) })];
  const code = people[0].last("welcome").code;
  for (let i = 1; i < seats; i++) people.push(await hello(host, false, { name: `P${i}`, code }));
  for (const c of people) c.send({ type: "ready", value: true });
  await until(() => people[0].last("seats")?.seats.length === seats && people[0].last("seats").seats.every((s) => s.ready), "every seat ready");
  people[0].send({ type: "start" });
  await until(() => people.every((c) => c.state), "the game starts");
  const watchers = [await hello(host, true, { name: "W1", code, watch: true }), await hello(host, false, { name: "W2", code, watch: true })];
  await until(() => watchers.every((c) => c.state), "both watchers see the board");
  if (play) for (const c of people) {
    autopilot(c);
    c.on(c.state);
  }
  return { code, people, watchers };
}

const states = (c) => c.raw.filter((r) => r.startsWith('{"type":"state"'));
// Frame n carries message n, so the bit of each message is known. A frame can be off the socket before it is unpacked.
async function bits(c) {
  await until(() => c.frames.length === c.got.length, "every frame unpacked");
  return c.frames.map((f, i) => ({ packed: f.packed, type: c.got[i].type, body: f.body }));
}

const host = await boot();

// --- 1. Whole games ------------------------------------------------------------------------------------------------------
let firstWelcome;
await Promise.all([4, 6].map(async (n) => {
  const { people, watchers: [packed, plain] } = await table(host, n);
  firstWelcome ??= people[0];
  await until(() => [...people, packed, plain].every((c) => c.state?.game.phase === "over"), `the ${n} seat game ends`, 60_000);
  const [a, b] = [states(packed), states(plain)].map((all) => all.map((r) => JSON.parse(r)));
  // The first state is a watcher's own, sent when it joined; the rest are one broadcast.
  assert.deepEqual(a.at(-1), b.at(-1), "the final state differs with compression");
  assert.deepEqual(states(packed).slice(1).slice(-b.length + 1), states(plain).slice(1), "a state differs with compression");
  for (const c of [packed, people[0]]) for (const f of await bits(c)) assert.equal(f.packed, f.type === "state", `${f.type} packed: ${f.packed}`);
  for (const c of [plain, people[1]]) for (const f of await bits(c)) assert(!f.packed, `${f.type} is packed for a client that did not offer it`);
  const fewer = (c) => 100 - (100 * c.ws._socket.bytesRead) / c.raw.reduce((sum, r) => sum + Buffer.byteLength(r), 0);
  for (const c of [packed, people[0]]) assert(fewer(c) >= 70, `only ${fewer(c).toFixed(1)}% fewer bytes`);
  const kb = (c) => Math.round(c.ws._socket.bytesRead / 1024);
  console.log(`ok 1 ${n} seats: ${b.length} states equal to the last; watcher ${kb(plain)} KB plain, ${kb(packed)} KB packed (${fewer(packed).toFixed(1)}% fewer), packed seat ${fewer(people[0]).toFixed(1)}% fewer; only states packed`);
}));

// --- 2. Secrets ----------------------------------------------------------------------------------------------------------
{
  const [w] = await bits(firstWelcome);
  assert(w.type === "welcome" && !w.packed && w.body.includes(firstWelcome.last("welcome").secret), "a seat's welcome is packed");
  const c = await open(host, true, { origin: `http://127.0.0.1:${host.port}` });
  assert.notEqual(c.ws.extensions, "", "the profile socket negotiated compression");
  c.send({ type: "profileHello", id: "h", caps: ["profilesV1", "recoveryV1"] });
  await until(() => c.got.length, "profile hello answered");
  c.send({ type: "profileCreate", id: "c", displayName: "Reed", login: "reed", pin: "4829", pinConfirm: "4829", color: "#2d6ee8" });
  await until(() => c.last("profileSession"), "a profile session");
  const { credential, recoveryCode } = c.last("profileSession");
  assert(credential && recoveryCode, JSON.stringify(c.last("profileSession")));
  const f = (await bits(c)).find((x) => x.type === "profileSession");
  assert(!f.packed && f.body.includes(credential) && f.body.includes(recoveryCode), "a profile's secrets are packed");
  assert((await bits(c)).every((x) => !x.packed), "a profile message is packed");
  console.log("ok 2 a seat's welcome, a profile credential and a recovery code arrive plain on sockets that can unpack");
}

// --- 3. Too big once unpacked, and garbage -------------------------------------------------------------------------------
{
  const { people, watchers } = await table(host, 4, false);
  const force = { threshold: 0 };
  const fits = await open(host, force);
  fits.ws.send(JSON.stringify({ type: "list", pad: "a".repeat(15_000) }));
  await until(() => fits.got.length, "a packed message under the limit is answered");
  assert.equal(fits.closed, null);
  const bomb = await open(host, force);
  const big = JSON.stringify({ type: "list", pad: "a".repeat(8 << 20) });
  const wire = deflateRawSync(big).length;
  assert(wire < 16 * 1024, "the bomb must be small on the wire, or the frame's own size refuses it");
  bomb.ws.send(big);
  await until(() => bomb.closed, "the bomb's socket closes");
  assert.equal(bomb.closed, 1009);
  assert.equal(bomb.got.length, 0, "the bomb was handled");
  const small = await open(host, force);
  small.ws.send(JSON.stringify({ type: "list", pad: "a".repeat(17_000) }));
  await until(() => small.closed, "a message just past the limit closes its socket");
  assert.equal(small.closed, 1009);
  const junk = await open(host, force);
  junk.ws._socket.write(Buffer.from([0xc1, 0x84, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff])); // packed bit set, body not deflate
  await until(() => junk.closed, "garbage closes its socket");
  assert.equal(junk.closed, 1007);
  assert(host.child.exitCode === null && [...people, ...watchers].every((c) => c.closed === null), "another socket was hurt");
  people[1].send({ type: "chat", text: "still here" });
  await until(() => people[0].last("chat")?.text === "still here", "the table still answers");
  console.log(`ok 3 8 MB packed into ${wire} bytes and 17 KB both close with 1009, garbage with 1007; 15 KB is answered; the table plays on`);
}

// --- 4. Other offers -----------------------------------------------------------------------------------------------------
for (const offer of [null, "permessage-deflate; server_max_window_bits=9", "permessage-deflate; client_max_window_bits=99", "x-webkit-deflate-frame", ";;;"]) {
  const res = await new Promise((resolve, reject) => {
    const req = request({ port: host.port, host: "127.0.0.1", headers: {
      connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": Buffer.alloc(16).toString("base64"),
      ...(offer ? { "sec-websocket-extensions": offer } : {}),
    } });
    req.on("upgrade", (r, socket) => { socket.destroy(); resolve(r); });
    req.on("response", resolve).on("error", reject).end();
  });
  assert.equal(res.statusCode, 101, `offer ${offer} refused`);
  assert.equal(res.headers["sec-websocket-extensions"], undefined, `offer ${offer} accepted`);
}
console.log("ok 4 no offer and four unknown offers are connected plain");
assert(!/message failed|Error/.test(host.stderr), host.stderr.slice(-1500));

// --- 5. The cap ----------------------------------------------------------------------------------------------------------
{
  const few = await boot({ DEFLATE_MAX: "2" });
  const packs = (c) => c.ws.extensions !== "";
  const a = await open(few, true), b = await open(few, true), third = await open(few, true);
  assert.deepEqual([a, b, third].map(packs), [true, true, false]);
  a.ws.close();
  await until(() => a.closed, "the first socket closes");
  const next = await open(few, true);
  assert(packs(next) && !packs(await open(few, true)), "a closed socket gives one place back");
  console.log("ok 5 DEFLATE_MAX=2: two sockets pack, the third is plain, and a closed one frees its place");
}

// --- 6. A packed seat that stops reading ---------------------------------------------------------------------------------
{
  const slow = await boot({ SEND_BACKLOG_MAX: String(256 * 1024), PING_MS: "600000" });
  const { people, watchers } = await table(slow, 4, false);
  const stuck = watchers[0];
  stuck.ws._socket.pause();
  for (const c of people) {
    autopilot(c);
    c.on(c.state);
  }
  await until(() => people[0].last("seats").watching === 1, "the watcher that stopped reading is cut", 20_000);
  assert([...people, watchers[1]].every((c) => c.closed === null), "a client that reads was cut");
  const kb = Math.round((people[0].ws._socket.bytesRead) / 1024);
  console.log(`ok 6 a packed watcher that stopped reading was cut; a packed seat had read only ${kb} KB off its socket by then`);
}
console.log(`deflate-prove passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(0);
