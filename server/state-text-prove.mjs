// #3124: one push turns the board and the log into text once and uses that text for every seat and watcher. This proof
// plays whole games on the real host, at 4 and 6 seats, with fog off and on. Each table has two people, one with today's
// capabilities and one with an old page's, bots, an old watcher and one with the feed. The names carry quotes,
// backslashes, dollar signs, emoji and text that looks like a piece of the message.
// The host loads server/state-text.mjs through a wrapper that checks, inside the host:
// 1. every state it makes equals JSON.stringify of the same message;
// 2. corners, edges and the log become text once per push, and so do the hexes with fog off. Behind fog, each seat's hexes
//    are its own copy with its own text, and the two watchers, who see the same, share one;
// 3. the texts of one push are never used by a later one.
// Outside it, every state a socket receives is one the host made for that viewer, and no push goes round the shared path.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { stateText } from "./state-text.mjs";

const TABLES = [[4, "off", 31241], [4, "on", 31242], [6, "off", 31243], [6, "on", 31244]];
const NAMES = ['"},"log":[', "$& $1 \\ $' $`", "🔥\\\"é\u2028", '"vertices":[]'];
const LIMIT_MS = 100_000;
const SHARED = ["hexes", "vertices", "edges", "log"];

// --- 1. By hand: missing fields, order, and names that look like JSON.
{
  const log = NAMES.map((name) => `${name} builds.`);
  const game = { hexes: [{ id: "0,0", pip: null }], gone: undefined, players: NAMES.map((name) => ({ name, hexes: undefined })), log, vertices: [], [NAMES[0]]: 1, edges: [{ log: "$&" }], seq: 1e21 };
  const texts = new Map();
  for (const msg of [{ type: "state", you: NAMES[1], game, legal: undefined, last: null }, { type: "state", you: null, game: { ...game, log: undefined } }, { type: "state", game: {} }]) {
    assert.equal(stateText(msg, texts), JSON.stringify(msg));
  }
  // Same content, other object: another viewer's list is never answered from the first one's text.
  const other = { game: { ...game, hexes: [{ id: "0,0", veiled: true }] } };
  assert.equal(stateText(other, texts), JSON.stringify(other));
  console.log("ok 1 missing fields, field order, odd names and a second viewer's own hexes equal JSON.stringify");
}

// --- 2. The wrapper that takes the module's place in the host.
const wrapper = (real) => `
import { stateText as real } from ${JSON.stringify(real)};
const plain = JSON.stringify;
const SHARED = ${JSON.stringify(SHARED)};
const seen = { states: 0, pushes: 0, plainStates: 0, bad: [], made: {}, viewers: { off: 0, on: 0 }, hexTexts: { off: 0, on: 0 } };
const counts = new Map(); // the lists of the push that runs now: list -> how often it became text
const past = new WeakSet(), current = new WeakSet(), viewer = new WeakMap(); // viewer: fogged hexes -> whose they are
const bad = (why) => seen.bad.length < 5 && seen.bad.push(why);
JSON.stringify = (value, ...rest) => {
  if (value?.type === "state" && value.game) seen.plainStates++;
  if (counts.has(value)) counts.set(value, counts.get(value) + 1);
  return plain(value, ...rest);
};
export function stateText(msg, texts) {
  if (past.has(texts)) bad("a later push used an earlier push's texts");
  if (!current.has(texts)) {
    current.add(texts);
    seen.pushes++;
    queueMicrotask(() => { past.add(texts); counts.clear(); });
  }
  const fog = msg.game.hexes.some((h) => h.veiled) ? "on" : "off";
  for (const key of SHARED) if (!counts.has(msg.game[key])) {
    counts.set(msg.game[key], 0);
    seen.made[key] = (seen.made[key] ?? 0) + 1;
    if (key === "hexes") seen.hexTexts[fog]++;
  }
  seen.viewers[fog]++;
  if (fog === "on") {
    if (!viewer.has(msg.game.hexes)) viewer.set(msg.game.hexes, msg.you);
    if (viewer.get(msg.game.hexes) !== msg.you) bad("two viewers shared the fogged hexes");
  }
  const out = real(msg, texts);
  seen.states++;
  if (out !== plain(msg)) bad("seq " + msg.game.seq + " for " + msg.you + " differs from JSON.stringify");
  for (const key of SHARED) if (counts.get(msg.game[key]) !== 1) bad(key + " became text " + counts.get(msg.game[key]) + " times in one push");
  return out;
}
process.on("message", () => process.send(seen));
`;
const preload = `data:text/javascript,${encodeURIComponent(`
import { registerHooks } from "node:module";
registerHooks({
  load(url, context, next) {
    if (!url.endsWith("/state-text.mjs")) return next(url, context);
    return { format: "module", shortCircuit: true, source: ${JSON.stringify(wrapper("REAL"))}.replace("REAL", url + "?real") };
  },
});
`)}`;

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-state-text-"));
let host, stderr = "";
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
setTimeout(() => {
  console.log(`FAIL the proof ran past ${LIMIT_MS / 1000} s\n${stderr}`);
  process.exit(1);
}, LIMIT_MS).unref();

// The host picks its own seeds, so each game starts from a room file at the roll-off.
function seat([count, fog, seed], i) {
  const code = `TXT${"ABCD"[i]}`;
  const deal = count > 4 ? createExpandedGame : createGame;
  const game = deal({ humans: NAMES.slice(0, 2).map((name) => ({ name })), bots: count - 2, seed, wayfarerMode: "on", numberTokens: "official" });
  assert.equal(game.players.length, count);
  // The deal draws the seat order, so the people are found by kind. They take the first two names, two bots the others.
  const people = game.players.filter((p) => p.kind === "human"), bots = game.players.filter((p) => p.kind === "bot");
  assert.equal(people.length, 2);
  [...people, ...bots].forEach((p, n) => { p.name = NAMES[n] ?? p.name; });
  const seats = game.players.map((p, n) => ({ id: `s${n}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}`, ...(p.kind === "bot" ? { bot: true } : {}) }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: count, chat: [], chatSeq: 0, game, seats, shape: 3, savedAt: Date.now(), variant: count > 4 ? "expanded" : "classic", wayfarerMode: "on", victoryTarget: 10, numberTokens: "official", ...(fog === "on" ? { fog, revealedHexIds: [] } : {}) }));
  return { code, count, fog, people: people.map((p) => p.id), names: new Map(game.players.map((p) => [p.id, p.name])) };
}

async function listen(t, who, hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}`);
  const c = { who, states: 0, feeds: 0, odd: new Set(), last: null };
  c.won = new Promise((resolve, reject) => {
    ws.on("close", () => reject(Error(`${t.code} ${who} closed before the win ${stderr}`)));
    ws.on("message", (data) => {
      const raw = String(data), m = JSON.parse(raw);
      if (m.type === "error") reject(Error(`${t.code} ${who}: ${m.message}`));
      if (m.type !== "state") return;
      try {
        assert.equal(raw, JSON.stringify(m), `${t.code} ${who}: a state is not the text JSON.stringify gives`);
        assert.equal(m.you, hello.watch ? null : t.people[hello.n], `${t.code} ${who}: another viewer's state`);
        for (const p of m.game.players) assert.equal(p.name, t.names.get(p.id), `${t.code} ${who}: a name changed`);
        if (m.game.phase !== "over") for (const p of m.game.players) assert.equal("resources" in p, p.id === m.you, `${t.code} ${who}: ${p.id}'s hand`);
      } catch (err) {
        return reject(err);
      }
      c.states++;
      if (m.feed) c.feeds++;
      for (const line of m.game.log) NAMES.forEach((name, n) => line.includes(name) && c.odd.add(n));
      c.last = m;
      if (m.game.phase === "over") resolve();
    });
  });
  c.won.catch(() => {});
  await once(ws, "open");
  const { n, ...rest } = hello;
  ws.send(JSON.stringify({ type: "hello", code: t.code, ...rest, ...(n === undefined ? {} : { secret: `${t.code}-${t.people[n]}` }) }));
  return c;
}

async function play(t) {
  const old = ["expanded", "fog"], now = [...old, "counter", "feed"];
  // The people sit last, so both watchers see the first roll. The turn timer plays the people's turns.
  const all = [
    await listen(t, "old watcher", { watch: true, caps: old }),
    await listen(t, "watcher", { watch: true, caps: now }),
    await listen(t, "old seat", { n: 1, caps: old }),
    await listen(t, "seat", { n: 0, caps: now }),
  ];
  await Promise.all(all.map((c) => c.won));
  for (const c of all) {
    assert(c.states > 20, `${t.code} ${c.who} saw only ${c.states} states`);
    assert.equal(c.feeds, c.who.startsWith("old") ? 0 : c.states, `${t.code} ${c.who}: feed`);
    assert.equal(c.odd.size, NAMES.length, `${t.code} ${c.who}: the log names every odd name`);
    for (const key of SHARED) assert.deepEqual(c.last.game[key], all[0].last.game[key], `${t.code} ${c.who}: the final ${key}`);
  }
  console.log(`ok 2 ${t.count} seats, fog ${t.fog}: a whole game, ${all.map((c) => `${c.who} ${c.states}`).join(", ")} states`);
  return all.reduce((n, c) => n + c.states, 0);
}

const tables = TABLES.map(seat);
host = spawn(process.execPath, ["--import", preload, "--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: {
    ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: path.join(dir, "results"), PROFILES_DIR: path.join(dir, "profiles"),
    BOT_ANSWER_MS: "0", PEOPLE_FIRST_MS: "0", OFFER_MS: "40", TURN_MS: "40", GRACE_MS: "600000", HOLD_MS: "600000",
  },
  stdio: ["ignore", "pipe", "pipe", "ipc"],
});
host.stderr.on("data", (d) => (stderr += d));
host.port = await new Promise((resolve, reject) => {
  host.once("exit", (code) => reject(Error(`host exit ${code}: ${stderr}`)));
  host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
});
let failed;
const received = await Promise.all(tables.map(play)).catch((err) => { failed = err; });
host.send("report");
const [seen] = await once(host, "message");
assert.deepEqual(seen.bad, [], "inside the host");
if (failed) throw failed;

// --- 3. What the host counted.
const got = received.reduce((a, b) => a + b, 0);
// A watcher's first state, sent when it joins, is no push. Everything else must have come through the shared path.
const joins = tables.length * 2;
assert.equal(seen.plainStates, joins, "a push went round the shared path");
assert(seen.pushes > 100 && seen.states > 2 * seen.pushes, JSON.stringify(seen));
for (const key of ["vertices", "edges", "log"]) assert.equal(seen.made[key], seen.pushes, `${key}: one text per push`);
assert(seen.hexTexts.off < seen.viewers.off && seen.viewers.on > 100 && seen.hexTexts.on > seen.viewers.on / 2, JSON.stringify(seen));
console.log(`ok 3 ${seen.states} states in ${seen.pushes} pushes equal JSON.stringify; ${got} received; corners, edges and log became text once per push; no two viewers shared fogged hexes (${seen.hexTexts.on} texts)`);
console.log("state-text-prove: ok");
process.exit(0);
