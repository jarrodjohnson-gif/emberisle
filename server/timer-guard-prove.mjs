// #3053: an error in one table's timer never ends the host or touches another table. Real hosts, real sockets:
// 1. Three saved games with damage that load() does not look for (corners without their `hexes`, one null corner, only null
//    corners) share a host with a healthy table. Damage it does look for never loads: damaged-save-prove (#3055). A damaged
//    seat rejoins and its turn runs out. The host never exits, the damaged table closes ("The table closed."), its room file
//    is kept byte for byte as `<code>.json.unsupported`, and the healthy table makes a move after it. A restart does not load
//    the damaged tables. On a host without the guard this fails: the host exits.
// 2. Every guarded kind of timer, with one injected error: it is logged in one line, the second try does the timer's work,
//    and the table stays open.
// 3. Every kind again with TIMER_FAILS errors: that table closes and is kept aside, and the log stops there.
// In 2 and 3 a second table on the same host makes a move afterwards. No log line holds a seat secret or a game.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { PROTO } from "../src/lib/net/proto.ts";

const FAILS = 3; // TIMER_FAILS in host.mjs
const hosts = new Set();
const dirs = [];
process.on("exit", () => {
  for (const h of hosts) h.proc.kill("SIGKILL");
  for (const d of dirs) for (const f of [d, `${d}.bak`]) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function folder() {
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-timer-guard-"));
  dirs.push(dir);
  return dir;
}
const roomFile = (dir, code) => path.join(dir, `${code}.json`);
const secretOf = (code, pid) => `secret-${code}-${pid}`;

// A saved game past setup, in `main` for `current`, with these hands. `bots` players come after the people.
function seed(dir, code, { people = 3, bots = 0, current = "p0", hands = {}, phase = "main", damage } = {}) {
  let g = createGame({ humans: ["Ember", "Tide", "Pine"].slice(0, people).map((name) => ({ name })), bots, seed: 13 });
  while (g.phase !== "roll") {
    const next = applyAction(g, g.current, chooseBotAction(g, g.current));
    assert.ifError(next.error);
    g = next.state;
  }
  g.players.sort((a, b) => a.id.localeCompare(b.id));
  Object.assign(g, { phase, current, dice: phase === "main" ? [3, 4] : g.dice });
  for (const v of g.vertices) v.harbor = null;
  for (const p of g.players) p.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, ...hands[p.id] };
  for (const r of RESOURCES) g.bank[r] = 19 - g.players.reduce((n, p) => n + p.resources[r], 0);
  damage?.(g);
  const seats = g.players.filter((p) => p.kind === "human").map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: secretOf(code, p.id) }));
  writeFileSync(roomFile(dir, code), JSON.stringify({ code, host: "s0", next: seats.length, chat: [], chatSeq: 0, game: g, seats, shape: 3, savedAt: Date.now() }));
}

async function boot(dir, env) {
  const proc = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, PROFILES_DIR: `${dir}/profiles`, RESULT_FAULT: "", SAVE_MS: "20", ACT_CAP: "1000", ACT_RATE: "1000",
      TURN_MS: "60000", TURN_TOTAL_MS: "600000", GRACE_MS: "60000", HOLD_MS: "60000", OFFER_MS: "60000", BOT_ANSWER_MS: "100", PEOPLE_FIRST_MS: "60000", TURN_VOTE_MS: "60000", ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const h = { proc, dir, out: "", err: "", port: 0, dead: null };
  hosts.add(h);
  proc.stdout.on("data", (d) => {
    h.out += d;
    h.port ||= Number(h.out.match(/listening (\d+)/)?.[1] ?? 0);
  });
  proc.stderr.on("data", (d) => (h.err += d));
  proc.on("exit", (code, signal) => (h.dead = signal ?? `code ${code}`));
  await until(h, () => h.port, "the host listens", 15000);
  return h;
}
async function stop(h) {
  alive(h);
  const gone = once(h.proc, "exit");
  h.proc.kill("SIGKILL");
  await gone;
  hosts.delete(h);
}
function alive(h) {
  if (h.dead) throw new Error(`the host exited (${h.dead}): one table's timer ended every table\n${h.err.slice(-1500)}`);
}
async function until(h, cond, what, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    alive(h);
    const got = cond();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out: ${what}\n${h.err.slice(-1500)}`);
    await sleep(10);
  }
}

async function sit(h, code, pid) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  const c = { ws, code, pid, state: null, msgs: [], closed: false };
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    c.msgs.push(m);
    if (m.type === "state") c.state = m;
  });
  ws.on("close", () => (c.closed = true));
  ws.on("error", () => {});
  c.send = (m) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: randomUUID(), ...m }));
  c.saw = (type, pred = () => true) => c.msgs.find((m) => m.type === type && pred(m));
  await once(ws, "open");
  c.send({ type: "hello", code, secret: secretOf(code, pid), proto: PROTO, caps: ["counter"] });
  await until(h, () => c.saw("welcome") || c.saw("error"), `${code}/${pid} is answered`);
  return c;
}
async function table(h, code, pids) {
  const seats = await Promise.all(pids.map((pid) => sit(h, code, pid)));
  await until(h, () => seats.every((c) => c.state), `${code} has its state`);
  return seats;
}
// The seat whose turn it is ends it, and every seat sees the next player's turn.
async function healthyMove(h, seats) {
  const seq = Math.max(...seats.map((c) => c.state.game.seq));
  const mover = seats.find((c) => c.pid === c.state.game.current);
  mover.send({ type: "pass" });
  await until(h, () => seats.every((c) => c.state.game.seq > seq && c.state.game.current !== mover.pid), "the healthy table makes a move");
}
const failures = (h, code) => h.err.split("\n").filter((l) => l.startsWith(`table ${code}: `) && l.includes(" timer failed ("));

// The table closed for its seats, its file stands aside with the bytes it had, and nothing more is logged about it.
async function closedAside(h, code, seats, bytes) {
  await until(h, () => seats.every((c) => c.closed), `${code} closes its sockets`);
  if (!seats.every((c) => c.saw("error", (m) => m.message === "The table closed."))) await sleep(500); // a host that died closed them
  alive(h);
  for (const c of seats) assert.equal(c.msgs.at(-1).message, "The table closed.", `${code}/${c.pid} is told`);
  const kept = `${roomFile(h.dir, code)}.unsupported`;
  await until(h, () => existsSync(kept), `${code} is kept aside`);
  assert(!existsSync(roomFile(h.dir, code)), `${code}.json is gone from the live rooms`);
  if (bytes) assert(readFileSync(kept).equals(bytes()), `${code}: the kept file has its original bytes`);
  const lines = h.err.split("\n").filter((l) => l.includes(code));
  assert(lines.length <= FAILS + 2, `${code} logged ${lines.length} lines:\n${lines.join("\n")}`);
  const back = await sit(h, code, "p0");
  assert(back.saw("error", (m) => m.message === "No table with that code"), `${code} is gone`);
  back.ws.close();
}
function cleanLog(h) {
  assert(!/secret-|"resources"|"hexes"/.test(h.err), `the log holds a secret or a game:\n${h.err}`);
}

// 1. Damaged saved tables beside a healthy one.
async function damaged() {
  const dir = folder();
  const damage = {
    DMGR: (g) => { for (const v of g.vertices) delete v.hexes; },
    DMGH: (g) => { g.vertices[0] = null; },
    DMGD: (g) => { g.vertices.fill(null); },
  };
  const codes = Object.keys(damage);
  for (const code of codes) seed(dir, code, { phase: code === "DMGD" ? "main" : "roll", damage: damage[code] });
  seed(dir, "FINE");
  const original = Object.fromEntries(codes.map((code) => [code, readFileSync(roomFile(dir, code))]));
  // SAVE_MS is long, so the file is not rewritten while the proof runs, except perhaps once right after the rejoin (#3050):
  // `last` follows what is on disk until the table closes.
  const h = await boot(dir, { TURN_MS: "2000", SAVE_MS: "60000" });
  const healthy = await table(h, "FINE", ["p0", "p1", "p2"]);
  const last = { ...original };
  const reader = setInterval(() => {
    for (const code of codes) {
      try {
        last[code] = readFileSync(roomFile(dir, code));
      } catch {}
    }
  }, 5);
  const seats = {};
  for (const code of codes) seats[code] = [await sit(h, code, "p0")];
  try {
    await Promise.all(codes.map((code) => closedAside(h, code, seats[code], () => last[code])));
  } finally {
    clearInterval(reader);
  }
  for (const code of codes) {
    const kept = JSON.parse(readFileSync(`${roomFile(dir, code)}.unsupported`, "utf8"));
    assert.deepEqual(kept.game, JSON.parse(original[code]).game, `${code}: the kept game is the one that was saved`);
  }
  await healthyMove(h, healthy);
  cleanLog(h);
  console.log(h.err.trim());
  await stop(h);
  const again = await boot(dir, {});
  assert.match(again.out + "", /restored 1 room\(s\): FINE/, "only the healthy table comes back");
  await table(again, "FINE", ["p0"]);
  await stop(again);
  console.log(`damaged tables ${codes.join(", ")}: closed alone and kept aside; the healthy table played on and came back after a restart`);
}

// 2 and 3. One scenario per kind: `act` makes the timer start, `done` is true once its work was done.
const wool = { p0: { grain: 1, ore: 1, timber: 1 }, p2: { grain: 2, ore: 2, wool: 2 } };
const withBot = { people: 2, bots: 1, hands: wool };
const botAsks = { people: 2, bots: 1, current: "p2", hands: { p0: { grain: 1 }, p2: { grain: 2, ore: 2, wool: 3 } } };
const askVote = async ([a]) => a.send({ type: "turnExtensionAsk", target: "p0", key: a.state.turnExtension.key });
const drop = async ([, b]) => b.ws.terminate();
const KINDS = {
  turn: { env: { TURN_MS: "1000" }, done: ([a]) => a.state.game.current === "p1" },
  extension: {
    env: { TURN_MS: "1500", TURN_EXTENSION_MS: "500" },
    act: async ([a, b]) => b.send({ type: "turnExtensionAsk", target: "p0", key: a.state.turnExtension.key }),
    done: ([a]) => a.saw("turnExtension", (m) => m.result?.outcome === "passed") && a.state.game.current === "p1",
  },
  vote: { env: { TURN_VOTE_MS: "500" }, act: askVote, done: ([a]) => a.state.turnExtension.result?.outcome === "failed" },
  "vote-push": { act: askVote, done: ([a]) => a.state.turnExtension.vote },
  offer: { room: botAsks, env: { OFFER_MS: "800" }, done: ([a]) => a.saw("tradeClosed") && a.state.game.current !== "p2" },
  "people-first": {
    room: withBot, env: { PEOPLE_FIRST_MS: "600" },
    act: async ([a]) => a.send({ type: "tradeAsk", give: { grain: 1 }, want: { wool: 1 } }),
    done: ([a]) => a.saw("tradeClosed", (m) => m.taker === "p2"),
  },
  "bot-answer": {
    room: withBot,
    act: async ([a]) => a.send({ type: "tradeAsk", give: { timber: 1 }, want: { wool: 1 } }),
    done: ([a]) => a.saw("tradeDeclined", (m) => m.by === "p2"),
  },
  "counter-answer": {
    room: botAsks,
    act: async ([a], h) => {
      const offer = await until(h, () => a.saw("tradeOffer", (m) => m.from === "p2"), "the bot asks");
      a.send({ type: "tradeCounter", tradeId: offer.tradeId, give: { wool: 2 }, want: { grain: 1 } });
      await until(h, () => a.saw("tradeCounter"), "the counter is on the table");
    },
    done: ([a]) => a.saw("tradeCounterClosed") || a.saw("tradeClosed"),
  },
  takeover: { env: { GRACE_MS: "3000" }, act: drop, done: ([a]) => a.state.game.players.find((p) => p.id === "p1").kind === "bot", left: 1 },
  hold: { env: { HOLD_MS: "3000" }, act: drop, done: ([a]) => a.msgs.findLast((m) => m.type === "seats").seats.every((s) => s.player !== "p1"), left: 1 },
  save: { act: async ([a]) => a.send({ type: "chat", text: "kept" }), done: (_, h) => readFileSync(roomFile(h.dir, "TIME"), "utf8").includes('"kept"') },
};

async function injected(kind, times) {
  const k = KINDS[kind];
  const dir = folder();
  seed(dir, "TIME", k.room ?? { people: 2, bots: 1 });
  seed(dir, "FINE");
  const h = await boot(dir, { ...k.env, RESULT_FAULT: `timer-TIME-${kind}:fail:${times}` });
  const [healthy, seats] = await Promise.all([table(h, "FINE", ["p0", "p1", "p2"]), table(h, "TIME", ["p0", "p1"])]);
  await k.act?.(seats, h);
  await until(h, () => failures(h, "TIME").length === times, `${times} failed ${kind} timer(s)`);
  const lines = failures(h, "TIME");
  lines.forEach((l, i) => assert.match(l, new RegExp(`^table TIME: ${kind}( \\w+)? timer failed \\(${i + 1} of ${FAILS}\\): Error: injected fault`)));
  if (times < FAILS) {
    await until(h, () => k.done(seats, h), `the second try of ${kind} does its work`);
    assert(!seats[0].closed && existsSync(roomFile(dir, "TIME")), `${kind}: the table stays open`);
  } else await closedAside(h, "TIME", seats.slice(0, k.left ?? seats.length));
  await healthyMove(h, healthy);
  assert.equal(failures(h, "TIME").length, times, `${kind}: no failure after that`);
  assert.equal(failures(h, "FINE").length, 0, `${kind}: the other table has no failure`);
  cleanLog(h);
  for (const c of [...healthy, ...seats]) c.ws.terminate();
  await stop(h);
  return lines[0];
}

const started = Date.now();
await damaged();
const jobs = Object.keys(KINDS).flatMap((kind) => [1, FAILS].map((times) => [kind, times]));
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let job; (job = jobs.shift()); ) {
    const line = await injected(...job).catch((err) => {
      throw new Error(`${job[0]} x${job[1]}: ${err.message}`, { cause: err });
    });
    console.log(`${job[1] === 1 ? "tried again" : "closed     "} ${line}`);
  }
}));
console.log(`timer-guard-prove ok (${Object.keys(KINDS).length} kinds of timer, ${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(0);
