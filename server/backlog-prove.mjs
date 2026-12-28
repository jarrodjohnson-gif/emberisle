// #2339: the host cuts a socket that stops reading once its unsent backlog passes SEND_BACKLOG_MAX. A five-seat expanded
// table (two scripted seats, three bots) plays game after game on fast bots, with one watcher that reads and one that
// never reads (its TCP socket paused right after `welcome`). With SEND_BACKLOG_MAX at 256 KiB and the ping far away, so
// only the backlog can cut anything:
// 1. the paused watcher is closed within 30 s: the seats see the watcher count fall to 1, and once it reads again its
//    socket is already closed;
// 2. the watcher that reads and both seats stay connected and keep getting `state` after that;
// 3. a seat whose socket is paused is closed too: the table sees it lost connection and holds it (away), the other seat
//    and the watcher stay connected;
// 4. once it reads again its socket is closed, and it sits back down with its secret: the same seat, and states again.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { PROTO } from "../src/lib/net/proto.ts";

const BACKLOG = 256 * 1024;
// The watcher bound is the issue's 30 s. A paused seat holds up its own turns (the turn timer moves for it), so frames
// come slower there; it gets twice as long.
const CUT_MS = 30_000;
const SEAT_CUT_MS = 60_000;
const started = Date.now();
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-backlog-"));
let host, stderr = "";
function fail(why, extra) {
  console.log(`FAIL ${why}`, extra === undefined ? "" : JSON.stringify(extra).slice(0, 1500));
  if (stderr) console.log(stderr.slice(-2000));
  host?.kill("SIGKILL");
  process.exit(1);
}
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(ROOMS_DIR, { recursive: true, force: true });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
setTimeout(() => fail("the proof ran past 110 s"), 110_000).unref();

host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: {
    ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: path.join(ROOMS_DIR, "results"), PROFILES_DIR: path.join(ROOMS_DIR, "profiles"),
    SEND_BACKLOG_MAX: String(BACKLOG),
    // The ping would also cut a socket that stops reading (it never reads the ping, so it never answers); keep it out of reach.
    PING_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000",
    // Fast bots and a short turn, so frames pile up; the action bucket never refuses the scripted seats.
    BOT_ANSWER_MS: "0", PEOPLE_FIRST_MS: "0", TURN_MS: "100", OFFER_MS: "200", SAVE_MS: "1000", ACT_RATE: "1000000", ACT_CAP: "1000000",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
host.stderr.on("data", (d) => (stderr += d));
const port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error(`host startup timeout: ${stderr}`)), 15000);
  host.once("exit", (code) => reject(Error(`host exit ${code}: ${stderr}`)));
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) { clearTimeout(timer); resolve(Number(m[1])); }
  });
});
const url = `ws://127.0.0.1:${port}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = 10000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) fail(`timed out: ${what}`);
    await wait(20);
  }
}

function client(name) {
  const ws = new WebSocket(url);
  const c = { name, ws, states: 0, logs: [], state: null, seats: null, watching: null, welcome: null, closed: null, error: null };
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "welcome") c.welcome = m;
    if (m.type === "seats") { c.seats = m.seats; c.watching = m.watching; }
    if (m.type === "state") { c.state = m; c.states++; }
    if (m.type === "log") c.logs.push(m.text);
    if (m.type === "error") c.error = m.message;
    c.onMessage?.(m);
  });
  ws.on("close", (code) => (c.closed = { code, at: Date.now() }));
  ws.on("error", () => {});
  c.raw = (m) => ws.send(JSON.stringify(m));
  c.opened = new Promise((r) => ws.once("open", r));
  return c;
}
async function hello(name, fields) {
  const c = client(name);
  await c.opened;
  c.raw({ type: "hello", name, proto: PROTO, caps: ["expanded"], ...fields });
  await until(() => c.welcome || c.error, `${name} welcome`);
  if (!c.welcome) fail(`${name} was refused`, c.error);
  return c;
}

// A scripted seat plays its own turns at once (roll, wayfarer, discard, setup, pass) and turns down every offer; the
// host seat also starts the next game when one ends, so frames keep coming for the whole proof.
let cid = 0;
function autopilot(c, lead) {
  const act = (a) => c.ws.readyState === c.ws.OPEN && c.raw({ ...c.state?.actionStamp, cid: `bp-${cid++}`, ...a });
  c.onMessage = (m) => {
    if (m.type === "tradeOffer") return act({ type: "tradeAnswer", tradeId: m.tradeId, yes: false });
    if (m.type !== "state") return;
    const l = m.legal, g = m.game;
    if (l.discard > 0) {
      const mine = g.players.find((p) => p.id === m.you).resources;
      const bag = {};
      let left = l.discard;
      for (const r of Object.keys(mine)) { const n = Math.min(left, mine[r]); if (n) bag[r] = n; left -= n; }
      return act({ type: "discard", resources: bag });
    }
    if (g.current !== m.you) return;
    if (l.actions.includes("roll")) return act({ type: "roll" });
    if (l.wayfarer.length) return act({ type: "rob", hexId: l.wayfarer[0], stealFrom: l.steal?.[l.wayfarer[0]]?.[0] ?? null });
    if (l.outpost.length) return act({ type: "place", kind: "outpost", id: l.outpost[0] });
    if (l.path.length) return act({ type: "place", kind: "path", id: l.path[0] });
    if (l.actions.includes("pass")) return act({ type: "pass" });
  };
  if (lead) {
    const again = setInterval(() => c.state?.game?.phase === "over" && c.ws.readyState === c.ws.OPEN && c.raw({ type: "again" }), 300);
    again.unref();
  }
}

// --- The table -----------------------------------------------------------------------------------------------------------
// Five seats, not six: `again` lets go of every seat with no socket (docs/design/rematch.md), and Lead sends it within
// 300 ms of each win. At six seats, a game that ended while Mate was cut in part 3 began again with Lead and four bots,
// and Mate's rejoin in part 4 was refused "Seat is gone." At five, a table without Mate has four seats, which is under an
// expanded game's five, so the host waits for Lead to choose and starts nothing. Mate's seat is held until it is back.
const lead = await hello("Lead", { variant: "expanded" });
const code = lead.welcome.code;
const mate = await hello("Mate", { code });
for (let i = 0; i < 3; i++) lead.raw({ type: "addBot" });
await until(() => lead.seats?.length === 5, "three bots");
autopilot(lead, true);
autopilot(mate, false);
for (const c of [lead, mate]) c.raw({ type: "ready", value: true });
await until(() => lead.seats.every((s) => s.ready), "every seat ready");
lead.raw({ type: "start" });
await until(() => lead.state && mate.state, "the game starts");
const reader = await hello("Reader", { code, watch: true });
const stuck = await hello("Stuck", { code, watch: true });
await until(() => lead.watching === 2, "two watchers counted");
stuck.ws._socket.pause();
const pausedAt = Date.now();
console.log(`table ${code}: 2 scripted seats, 3 bots, 2 watchers; SEND_BACKLOG_MAX ${BACKLOG} B, ping every 600 s`);

// 1. The paused watcher is closed within 30 s.
await until(() => lead.watching === 1, "the paused watcher is closed (watcher count back to 1)", CUT_MS);
const cutMs = Date.now() - pausedAt;
console.log(`ok 1 the paused watcher was closed ${(cutMs / 1000).toFixed(1)} s after it stopped reading (seats see 1 watcher)`);
stuck.ws._socket.resume();
await until(() => stuck.closed, "the paused watcher sees its socket closed once it reads again");
console.log(`ok 1 once it reads again, the paused watcher's socket is closed (code ${stuck.closed.code})`);

// 2. The watcher that reads and both seats stay connected and keep getting state.
const before = [lead, mate, reader].map((c) => c.states);
await until(() => [lead, mate, reader].every((c, i) => c.states >= before[i] + 5), "seats and the reading watcher keep getting state");
for (const c of [lead, mate, reader]) if (c.closed) fail(`${c.name} was closed`, c.closed);
console.log(`ok 2 Lead, Mate and Reader stay connected and keep getting state (${[lead, mate, reader].map((c, i) => `${c.name} +${c.states - before[i]}`).join(", ")})`);

// 3. A paused seat is closed and held.
const secret = mate.welcome.secret;
const seatId = mate.welcome.you;
await until(() => mate.state?.game?.current !== mate.state?.you, "a turn that is not Mate's");
mate.ws._socket.pause();
const seatPausedAt = Date.now();
await until(() => lead.seats?.find((s) => s.id === seatId)?.away && lead.logs.includes("Mate lost connection."), "the paused seat is closed and held", SEAT_CUT_MS);
console.log(`ok 3 the paused seat was closed ${((Date.now() - seatPausedAt) / 1000).toFixed(1)} s after it stopped reading; the table says "Mate lost connection." and holds the seat`);
if (lead.closed || reader.closed) fail("the other seat or the reading watcher was closed", { lead: lead.closed, reader: reader.closed });
console.log("ok 3 Lead and Reader stay connected");

// 4. It reads again, finds its socket closed, and sits back down with its secret.
mate.ws._socket.resume();
await until(() => mate.closed, "the paused seat sees its socket closed once it reads again");
console.log(`ok 4 once it reads again, the paused seat's socket is closed (code ${mate.closed.code})`);
const back = await hello("Mate", { code, secret });
if (back.welcome.you !== seatId) fail("the rejoin got another seat", { was: seatId, now: back.welcome.you });
autopilot(back, false);
await until(() => back.states >= 3 && !lead.seats.find((s) => s.id === seatId)?.away, "the rejoined seat gets state and is not away");
console.log(`ok 4 Mate sat back down with its secret in seat ${seatId} and gets state again (${back.states} so far)`);
if (/message failed|Error/.test(stderr)) fail("the host logged an error", stderr.slice(-1500));
console.log(`backlog-prove passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exit(0);
