// #3060: six safety lines in host.mjs that no other proof fails without. Real hosts over sockets, one per check.
//  1. commitRoom() waits for the save in flight, so an older save never lands on top of the final result.
//  2. flushAll() also writes a table whose save is in flight, so a stop keeps the newest change.
//  3. flush() removes a table that closed while its save was in flight, so a restart does not bring it back.
//  4. sweepOrphans() leaves the temp file of a process that is still running.
//  5. handle() refuses a lobby change while the new game is being written.
//  6. load() drops saved needs that are not valid.
// Checks 1, 2, 3 and 5 hold one save open. GATE below is loaded into the host before host.mjs: it stops the first room
// save whose text holds a marker, just before its bytes are written, until the proof lets it go. Nothing is timed by sleeps.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";

// Runs inside the host. `open` counts room saves begun (each starts with a mkdir of ROOMS_DIR) and not yet renamed.
const GATE = `
import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
const p = fs.promises;
const { mkdir, writeFile, open, rename } = p;
const ROOMS = path.resolve(process.env.ROOMS_DIR);
const ours = (f) => path.dirname(path.resolve(String(f))) === ROOMS;
let marker = null, go = null, saves = 0;
const pass = (text) => {
  if (marker === null || !String(text).includes(marker)) return;
  marker = null;
  return new Promise((r) => { go = r; process.send({ held: true }); });
};
p.mkdir = (dir, o) => { if (path.resolve(String(dir)) === ROOMS) saves++; return mkdir(dir, o); };
p.writeFile = async (f, text, ...o) => { if (ours(f)) await pass(text); return writeFile(f, text, ...o); };
p.open = async (f, ...o) => {
  const fh = await open(f, ...o);
  if (ours(f)) { const write = fh.writeFile.bind(fh); fh.writeFile = async (text, ...a) => { await pass(text); return write(text, ...a); }; }
  return fh;
};
p.rename = async (a, b) => { await rename(a, b); if (ours(b)) saves--; };
syncBuiltinESMExports();
process.on("message", (m) => {
  if (m.hold) marker = m.hold;
  if (m.go) go();
  process.send({ id: m.id, open: saves });
});
`;

const dirs = [];
const hosts = new Set();
process.on("exit", () => {
  for (const h of hosts) h.kill("SIGKILL");
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
setTimeout(() => {
  console.log("FAIL the proof ran past 60 s");
  process.exit(1);
}, 60_000).unref();
async function until(ok, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await ok();
    if (got) return got;
    if (Date.now() > end) assert.fail(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

function folders() {
  const root = mkdtempSync(path.join(tmpdir(), "emberisle-safety-"));
  dirs.push(root);
  const d = { rooms: path.join(root, "rooms"), results: path.join(root, "results"), profiles: path.join(root, "profiles") };
  mkdirSync(d.rooms);
  mkdirSync(d.results);
  return d;
}
const fileOf = (d, code) => path.join(d.rooms, `${code}.json`);
const readRoom = (d, code) => JSON.parse(readFileSync(fileOf(d, code), "utf8"));

async function start(d) {
  const proc = spawn(process.execPath, ["--import", "./register.mjs", "--import", `data:text/javascript,${encodeURIComponent(GATE)}`, "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: d.rooms, RESULTS_DIR: d.results, PROFILES_DIR: d.profiles, SAVE_MS: "50", RESULT_FAULT: "", ACT_CAP: "1000", ACT_RATE: "1000", TURN_MS: "60000", GRACE_MS: "60000", HOLD_MS: "60000", LOBBY_HOLD_MS: "60000" },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  hosts.add(proc);
  const h = { proc, out: "", err: "", held: false };
  const answers = new Map();
  proc.stdout.on("data", (x) => (h.out += x));
  proc.stderr.on("data", (x) => (h.err += x));
  proc.on("message", (m) => (m.held ? (h.held = true) : answers.get(m.id)?.(m)));
  const exited = new Promise((r) => proc.once("exit", (code, sig) => (hosts.delete(proc), r(sig ?? code))));
  const ask = (m) =>
    new Promise((r) => {
      const id = randomUUID();
      answers.set(id, r);
      proc.send({ ...m, id });
    });
  // The next room save whose text holds `marker` stops before it writes; `go` lets it on.
  h.hold = (marker) => ask({ hold: marker });
  h.isHeld = () => until(() => h.held, "the save to be held open");
  h.go = () => ask({ go: true });
  h.open = async () => (await ask({})).open;
  h.stop = (sig) => (proc.kill(sig), exited);
  h.port = await until(() => {
    if (proc.exitCode !== null) assert.fail(`the host exited ${proc.exitCode} before listening: ${h.err}`);
    return Number(h.out.match(/listening (\d+)/)?.[1]);
  }, "the host to listen", 15_000);
  return h;
}

async function client(h, hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  const c = { inbox: [], state: null };
  ws.on("error", () => {});
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "state") c.state = m;
    c.inbox.push(m);
  });
  c.next = (type, ok = () => true) => until(() => c.inbox.find((m) => m.type === type && ok(m)), `a ${type} message`);
  c.send = (m) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: randomUUID(), ...m }));
  await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
  c.send({ type: "hello", ...hello });
  return c;
}
// Ember opens a table, alone in it.
async function lobby(h) {
  const c = await client(h, { name: "Ember" });
  c.code = (await c.next("welcome")).code;
  return c;
}
// A chat, whose save is then held open.
async function heldChat(h, c, text) {
  await h.hold(text);
  c.send({ type: "chat", text });
  await h.isHeld();
}
const chatted = (room, text) => room.chat.some((m) => m.text === text);

// A game with a frozen roster where p0's pass gives p1 the win: p1 holds enough point fortunes as its turn starts.
function seedWin(d, code) {
  let g = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0, seed: 17 });
  while (g.phase !== "roll") {
    const r = applyAction(g, g.current, chooseBotAction(g, g.current));
    assert.ifError(r.error);
    g = r.state;
  }
  g.players.sort((a, b) => a.id.localeCompare(b.id));
  for (const p of g.players) for (const k of Object.keys(p.resources)) p.resources[k] = 0;
  g.players[1].hidden.vp = 10;
  g.current = "p0";
  g.phase = "main";
  const seats = g.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  const roster = { v: 1, gameId: randomUUID(), startedAt: Date.now() - 60_000, policy: 1, eligible: true, players: seats.map((s) => ({ pid: s.pid, seat: s.id, profileId: null, name: s.name, color: s.color, kind: "human" })) };
  writeFileSync(fileOf(d, code), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game: g, seats, roster, shape: 3, savedAt: Date.now() }));
}

async function check(name, fn) {
  const t = Date.now();
  await fn(folders());
  console.log(`${name}: ok (${Date.now() - t} ms)`);
}

await check("1 commitRoom waits for the save in flight", async (d) => {
  seedWin(d, "WINS");
  const h = await start(d);
  const c = await client(h, { code: "WINS", secret: "WINS-p0" });
  await c.next("state");
  await heldChat(h, c, "before the win");
  c.send({ type: "pass" });
  // Refused with these words only once the game is over in memory, and a refusal saves nothing.
  c.send({ type: "need", kinds: [] });
  await c.next("error", (m) => m.message === "Needs are available during a game.");
  // A final save that did not wait lands now, so the held one is the last to land.
  await until(async () => (await h.open()) === 1, "every save but the held one to land");
  await h.go();
  await c.next("state", (m) => m.game.phase === "over");
  await until(async () => (await h.open()) === 0, "every save to land");
  await h.stop("SIGKILL");
  assert.equal(readRoom(d, "WINS").game.phase, "over", "the older save landed on top of the final result");
});

await check("2 a stop writes a table whose save is in flight", async (d) => {
  const h = await start(d);
  const c = await lobby(h);
  await until(() => existsSync(fileOf(d, c.code)), "the first save");
  await heldChat(h, c, "last words");
  assert.equal(chatted(readRoom(d, c.code), "last words"), false, "the held save is not on disk yet");
  assert.equal(await h.stop("SIGTERM"), 143);
  assert.equal(chatted(readRoom(d, c.code), "last words"), true, "the stop lost the change whose save was in flight");
});

await check("3 a table closed during its save stays closed", async (d) => {
  let h = await start(d);
  const c = await lobby(h);
  await heldChat(h, c, "closing time");
  c.send({ type: "leave" });
  const gone = async () => {
    const late = await client(h, { code: c.code, name: "Tide" });
    return until(() => late.inbox.find((m) => m.type === "error" || m.type === "welcome"), "an answer about the closed table");
  };
  await until(async () => (await gone()).message === "No table with that code", "the table to close");
  await h.go();
  await until(async () => (await h.open()) === 0, "the held save to land");
  await h.stop("SIGTERM");
  h = await start(d);
  assert.equal((await gone()).message, "No table with that code", "the closed table came back after a restart");
  assert.deepEqual(readdirSync(d.rooms).filter((n) => n.startsWith(c.code)), [], "the closed table left a file");
  await h.stop("SIGKILL");
});

await check("4 the startup sweep leaves a running process's temp file", async (d) => {
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  for (const dir of [d.rooms, d.results]) for (const pid of [process.pid, ended]) writeFileSync(path.join(dir, `.HALF.json.${pid}.0a1b2c.tmp`), "half");
  const h = await start(d);
  for (const dir of [d.rooms, d.results]) {
    assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".tmp")), [`.HALF.json.${process.pid}.0a1b2c.tmp`], `the sweep of ${path.basename(dir)} keeps only the running process's file`);
  }
  await h.stop("SIGKILL");
});

await check("5 no lobby change while a game is starting", async (d) => {
  const h = await start(d);
  const c = await lobby(h);
  for (let i = 0; i < 2; i++) c.send({ type: "addBot" });
  c.send({ type: "ready", value: true });
  await c.next("seats", (m) => m.seats.length === 3 && m.seats.every((s) => s.ready));
  await h.hold('"game":{');
  c.send({ type: "start" });
  await h.isHeld();
  c.inbox.length = 0;
  c.send({ type: "setVictoryTarget", value: 7 });
  const answer = await until(() => c.inbox.find((m) => m.type === "error" || m.type === "seats"), "an answer to the change");
  await h.go();
  await c.next("state");
  assert.equal(c.state.game.victoryTarget, 10, "the game starts with the target it was started with");
  assert.equal(answer.type, "error", `the lobby changed while the game was starting: the table says ${answer.victoryTarget} points, the game ${c.state.game.victoryTarget}`);
  assert.equal(answer.message, "The table has updated. Please try again.");
  await h.stop("SIGKILL");
});

await check("6 a restored table drops needs that are not valid", async (d) => {
  const needs = [{ kinds: ["gold"], turnsLeft: 2 }, { kinds: ["ore", "ore"], turnsLeft: 2 }, { kinds: ["ore"], turnsLeft: 99 }, { kinds: ["clay"], turnsLeft: 1 }];
  const { players } = createGame({ humans: ["Ember", "Tide", "Pine", "Moss"].map((name) => ({ name })), bots: 0, seed: 14 });
  const seats = needs.map((need, i) => ({ id: `s${i}`, name: players[i].name, color: players[i].color, ready: false, pid: null, secret: `NEED-${i}`, needs: need }));
  writeFileSync(fileOf(d, "NEED"), JSON.stringify({ code: "NEED", host: "s0", next: 4, chat: [], chatSeq: 0, game: null, seats, shape: 3, savedAt: Date.now() }));
  const h = await start(d);
  const c = await client(h, { code: "NEED", secret: "NEED-0" });
  const { seats: shown } = await c.next("seats");
  assert.deepEqual(shown.map((s) => s.needs), [[], [], [], ["clay"]], "only the valid need is restored");
  await h.stop("SIGKILL");
});

console.log("host-safety-prove ok");
process.exit(0);
