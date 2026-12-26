// #3055: a saved game with a part missing or broken is set aside at boot, and every good save loads. Real hosts, real sockets:
// 1. One saved classic game damaged one way per table (its island, bank, deck, log, a player's cards, whose turn it is, a
//    person's seat), and a five seat game that lost its hands. Each file is kept byte for byte as `<code>.json.unsupported`
//    with its reason logged, no seat of it comes back, and the host stays up. A healthy table beside them plays on, and a
//    second boot touches none of the kept files.
// 2. Good saves are never set aside: games at every phase, played by the bots from many boards with three and four seats,
//    each also as the oldest host this one reads would have written it (shape 2, without OPTIONAL). Every one is restored
//    and gives its seat a board. No file of theirs is kept aside or removed.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { PROTO } from "../src/lib/net/proto.ts";

// The game and player fields that arrived after shape 2 (2026-10-03), so an older save may lack them.
const OPTIONAL = { game: ["wayfarerMode", "victoryTarget", "winReason", "rolls", "rollSums", "lastProduction"], player: ["goodsLost", "tally", "seat"], rollOff: ["first", "tied", "settled"] };
const PHASES = ["rollOff", "setupSettle", "setupRoad", "roll", "discard", "robber", "main", "over"];
const hosts = new Set();
const dirs = [];
process.on("exit", () => {
  for (const h of hosts) h.proc.kill("SIGKILL");
  for (const d of dirs) for (const f of [d, `${d}.bak`]) rmSync(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function folder() {
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-damaged-save-"));
  dirs.push(dir);
  return dir;
}
const roomFile = (dir, code) => path.join(dir, `${code}.json`);
const secretOf = (code, pid) => `secret-${code}-${pid}`;

async function boot(dir) {
  const proc = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, PROFILES_DIR: `${dir}/profiles`, RESULT_FAULT: "", SAVE_MS: "20", ACT_CAP: "1000", ACT_RATE: "1000", TURN_MS: "60000", TURN_TOTAL_MS: "600000", GRACE_MS: "60000", HOLD_MS: "60000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const h = { proc, out: "", err: "", port: 0, dead: null };
  hosts.add(h);
  proc.stdout.on("data", (d) => {
    h.out += d;
    h.port ||= Number(h.out.match(/listening (\d+)/)?.[1] ?? 0);
  });
  proc.stderr.on("data", (d) => (h.err += d));
  proc.on("exit", (code, signal) => (h.dead = signal ?? `code ${code}`));
  await until(h, () => h.port, "the host listens", 20000);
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
  if (h.dead) throw new Error(`the host exited (${h.dead})\n${h.err.slice(-1500)}`);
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

// One seat comes back: `state` is its board, `error` the host's refusal.
async function sit(h, code, pid) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  const c = { ws, pid, state: null, error: null };
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "state") c.state = m;
    if (m.type === "error") c.error ??= m.message;
  });
  ws.on("error", () => {});
  c.send = (m) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: randomUUID(), ...m }));
  await once(ws, "open");
  c.send({ type: "hello", code, secret: secretOf(code, pid), proto: PROTO, caps: ["expanded"] });
  await until(h, () => c.state || c.error, `${code}/${pid} is answered`);
  return c;
}

// The bots play `g` on; `seen` gets every state.
function play(g, steps, seen = () => {}) {
  for (let i = 0; i < steps && g.phase !== "over"; i++) {
    const pid = g.phase === "discard" ? Object.keys(g.discardNeeded).find((id) => g.discardNeeded[id] > 0) : g.current;
    const next = applyAction(g, pid, chooseBotAction(g, pid));
    assert.ifError(next.error);
    g = next.state;
    seen(g);
  }
  return g;
}
const people = (n) => ["Ember", "Tide", "Pine", "Dune", "Moss"].slice(0, n).map((name) => ({ name }));
const roomOf = (code, game, shape = 3) => ({
  code, host: "s0", next: game.players.length, chat: [], chatSeq: 0, game, shape, savedAt: Date.now(),
  seats: game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: secretOf(code, p.id) })),
});
const codeOf = (tag, n) => `${tag}${String.fromCharCode(65 + Math.floor(n / 676), 65 + (Math.floor(n / 26) % 26), 65 + (n % 26))}`;

// 1. Damage, one way per table: what is done to the saved room, and the reason the host must log.
const some = (room) => room.game.players[1];
const DAMAGE = [
  ["not the classic island", (r) => delete r.game.hexes],
  ["not the classic island", (r) => r.game.hexes.pop()],
  ["not the classic island", (r) => r.game.hexes.push(null)],
  ["bad board", (r) => (r.game.vertices = {})],
  ["bad board", (r) => (r.game.edges = null)],
  ["bad inventory", (r) => delete r.game.deck],
  ["bad inventory", (r) => (r.game.deck[0] = null)],
  ["bad inventory", (r) => delete r.game.bank],
  ["bad inventory", (r) => delete r.game.bank.ore],
  ["bad hands", (r) => delete some(r).resources],
  ["bad hands", (r) => (some(r).resources.wool = null)],
  ["bad fortunes", (r) => delete some(r).hidden.vp],
  ["bad fortunes", (r) => (some(r).boughtThisTurn = {})],
  ["bad players", (r) => delete some(r).hidden],
  ["bad players", (r) => delete some(r).boughtThisTurn],
  ["bad players", (r) => delete some(r).id],
  ["bad players", (r) => delete some(r).kind],
  ["bad players", (r) => (r.game.players[1] = null)],
  ["bad players", (r) => (r.game.current = "p9")],
  ["bad discards", (r) => delete r.game.discardNeeded],
  ["bad log", (r) => delete r.game.log],
  ["a game without vertices", (r) => delete r.game.vertices],
  ["a game without players", (r) => delete r.game.players],
  ["bad phase", (r) => (r.game.phase = null)],
  ["no game", (r) => delete r.game],
  ["seat 0 plays nobody in the game", (r) => (r.seats[0].pid = "p9")],
  ["seat 1 plays nobody in the game", (r) => delete r.seats[1].pid],
];

async function damaged() {
  const dir = folder();
  const saved = play(createGame({ humans: people(3), bots: 0, seed: 3055 }), 60);
  assert.equal(saved.variant, undefined);
  const files = {};
  const add = (code, why, room) => {
    files[code] = { why, text: JSON.stringify(room) };
    writeFileSync(roomFile(dir, code), files[code].text);
  };
  DAMAGE.forEach(([why, break_], n) => {
    const code = codeOf("D", n);
    const room = structuredClone(roomOf(code, saved));
    break_(room);
    add(code, why, room);
  });
  const five = roomOf("DFIV", play(createExpandedGame({ humans: people(5), bots: 0, seed: 3055 }), 60));
  delete five.game.players[2].resources;
  add("DFIV", "bad hands", five);
  const codes = Object.keys(files);
  writeFileSync(roomFile(dir, "FINE"), JSON.stringify(roomOf("FINE", saved)));

  const h = await boot(dir);
  const healthy = await Promise.all(saved.players.map((p) => sit(h, "FINE", p.id)));
  const wrong = [];
  for (const code of codes) {
    const kept = `${roomFile(dir, code)}.unsupported`;
    if (!existsSync(kept) || existsSync(roomFile(dir, code))) wrong.push(`${code} (${files[code].why}): ${existsSync(roomFile(dir, code)) ? "loaded" : "deleted"}, not set aside`);
    else {
      assert.equal(readFileSync(kept, "utf8"), files[code].text, `${code} is kept byte for byte`);
      assert(h.err.includes(`unsupported room file: ${code}.json (${files[code].why}); kept as ${code}.json.unsupported`), `${code} is refused for: ${files[code].why}\n${h.err}`);
    }
  }
  assert.deepEqual(wrong, [], `every damaged game is set aside\n${wrong.join("\n")}`);
  assert.match(h.out, /restored 1 room\(s\): FINE\n/, "only the healthy table is restored");
  const back = await Promise.all(codes.map((code) => sit(h, code, "p0")));
  for (const c of back) assert.equal(c.error, "No table with that code");
  // The healthy table makes a move after all of them were asked for.
  const seq = healthy[0].state.game.seq;
  const { phase, current } = healthy[0].state.game;
  assert(["roll", "main"].includes(phase), `the healthy game waits for a roll or a pass, not ${phase}`);
  healthy.find((c) => c.pid === current).send({ type: phase === "roll" ? "roll" : "pass" });
  await until(h, () => healthy.every((c) => c.state?.game.seq > seq), "the healthy table makes a move");
  assert(!h.err.includes("secret-") && !h.err.includes('"resources"'), `the log holds a secret or a game\n${h.err}`);
  await stop(h);
  const again = await boot(dir);
  for (const code of codes) assert.equal(readFileSync(`${roomFile(dir, code)}.unsupported`, "utf8"), files[code].text, `${code} is untouched by the second boot`);
  assert.match(again.out, /restored 1 room\(s\): FINE\n/, "the healthy table comes back again");
  await stop(again);
  console.log(`set aside: ${codes.length} damaged games, each kept byte for byte with its reason; the host stayed up and the healthy table played on`);
}

// The save as the first shape-2 host would have written it.
function asOld(game) {
  const g = structuredClone(game);
  for (const k of OPTIONAL.game) delete g[k];
  for (const p of g.players) for (const k of OPTIONAL.player) delete p[k];
  if (g.rollOff) for (const k of OPTIONAL.rollOff) delete g.rollOff[k];
  return g;
}

async function good() {
  const dir = folder();
  const rooms = [];
  const add = (game, shape) => {
    const code = codeOf("G", rooms.length);
    rooms.push({ code, pid: game.players[0].id, phase: game.phase });
    writeFileSync(roomFile(dir, code), JSON.stringify(roomOf(code, game, shape)));
  };
  for (let seed = 1; seed <= 12; seed++) {
    // The last state of each phase, so the saves come from early and late in a game.
    const at = {};
    const first = createGame({ humans: people(seed % 2 ? 3 : 4), bots: 0, seed, winnerFirst: seed % 3 === 0, victoryTarget: seed % 4 ? 10 : 7, wayfarerMode: seed % 5 ? "on" : "off", numberTokens: seed % 2 ? "official" : "random" });
    at[first.phase] = first;
    play(first, 4000, (g) => (at[g.phase] = g));
    for (const g of Object.values(at)) {
      add(g, 3);
      add(asOld(g), 2);
    }
  }
  assert.deepEqual(PHASES.filter((p) => !rooms.some((r) => r.phase === p)), [], "every phase is saved");
  const h = await boot(dir);
  assert(!h.err.includes("unsupported room file"), `a good save was set aside\n${h.err}`);
  assert(!/unreadable|bad game|stale/.test(h.err), `a good save was refused\n${h.err}`);
  assert(h.out.includes(`restored ${rooms.length} room(s)`), `all ${rooms.length} good saves are restored\n${h.out}`);
  assert.equal(readdirSync(dir).filter((f) => f.endsWith(".json")).length, rooms.length, "every file is still there");
  for (const r of rooms) {
    const c = await sit(h, r.code, r.pid);
    assert(c.state?.game.players.some((p) => p.id === r.pid && p.resources), `${r.code} (${r.phase}) gives its seat a board, not "${c.error}"`);
    c.ws.terminate();
  }
  await stop(h);
  console.log(`loaded: ${rooms.length} good saves at ${PHASES.length} phases, half of them without the ${Object.values(OPTIONAL).flat().length} fields an older host left out`);
}

const started = Date.now();
await good();
await damaged();
console.log(`damaged-save-prove ok (${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(0);
