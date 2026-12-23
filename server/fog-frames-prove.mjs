// #2341: at a fog table, no frame to any seat, watcher or feed socket carries a veiled hex's terrain or pip, over whole
// bot games on a real host. fog-prove checks chosen states and moments; this reads every frame of every type.
// Six seeded games (two each of 3, 4 and 6 seats) of one person, whose turns the host's timer plays, and bots. Each table
// has the person's socket, a watcher, and a watcher whose hello lists `feed`, all there from the first roll to the win.
// The host picks its own seeds, so each game starts from a room file at the roll-off. Before the win frame:
// 1. A hex veiled in the recipient's latest `state` has no `terrain` or `pip` field in any frame, and no object, map entry
//    or line of text in the frame names it together with its terrain. The same holds inside the `state` itself.
// 2. No frame has a `seed`, `rng`, `wastes` or `spiral` field, at any depth.
// 3. The veil is the shared rule (#2124), so rule 1 cannot pass on a host that stops veiling: a hex shows only once a
//    piece touches it or the wayfarer is moved onto it, it then shows the truth, and all three sockets agree.
// The sweep stops at the win frame, where every socket gets the full board (#2197 owns the win itself).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { RESOURCES, RESOURCE_LABEL, TERRAIN_LABEL } from "../src/lib/game/types.ts";

const GAMES = [[3, 23411], [3, 23412], [4, 23413], [4, 23414], [6, 23415], [6, 23416]];
const GAME_MS = 90_000;
const CAPS = ["expanded", "counter", "fog"];
const SECRETS = ["seed", "rng", "wastes", "spiral"];

// --- The leak check. `veiled` maps a veiled hex id to a pattern for its terrain's words.
const WORDS = Object.fromEntries(Object.keys(TERRAIN_LABEL).map((t) => [t, new RegExp(`\\b(${[t, TERRAIN_LABEL[t], RESOURCE_LABEL[t]].filter(Boolean).join("|")})\\b`, "i")]));
const mentions = new Map();
// A hex id inside longer text, and not as part of a corner's or edge's decimal coordinates.
function mention(id) {
  if (!mentions.has(id)) mentions.set(id, new RegExp(`(?<![\\d.,-])${id}(?!\\d|[.,]\\d)`));
  return mentions.get(id);
}
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// The first leak in a parsed frame, or null. For a socket that has had no state yet, every hex is veiled.
function leak(frame, veiled) {
  let found = null;
  const report = (why, at) => { found ??= `${why} in ${JSON.stringify(at).slice(0, 300)}`; };
  const named = (text) => [...veiled.keys()].filter((id) => text.includes(id) && mention(id).test(text));
  // Returns every veiled hex named anywhere under `node`. `key` is the field or map key that holds it.
  function walk(node, key) {
    if (typeof node === "string") {
      const ids = named(node);
      for (const id of ids) if (veiled.get(id).test(node)) report(`text names veiled ${id} with its terrain`, node);
      return ids;
    }
    if (node === null || typeof node !== "object") return [];
    const under = new Set();
    // The strings that sit side by side in this object or list, its keys, and the key it hangs from.
    const beside = Array.isArray(node) ? [] : Object.keys(node);
    if (key !== undefined) beside.push(key);
    for (const [k, v] of Object.entries(node)) {
      if (!Array.isArray(node) && SECRETS.includes(k)) report(`a ${k} field`, node);
      if (typeof v === "string") beside.push(v);
      for (const id of walk(v, Array.isArray(node) ? undefined : k)) under.add(id);
    }
    const here = new Set(beside.flatMap(named));
    for (const id of here) {
      under.add(id);
      if (beside.some((s) => veiled.get(id).test(s))) report(`veiled ${id} beside its terrain`, node);
    }
    if (!Array.isArray(node) && (has(node, "terrain") || has(node, "pip"))) for (const id of under) report(`veiled ${id} with a terrain or pip field`, node);
    return [...under];
  }
  walk(frame);
  return found;
}

// The check itself, on frames that leak and frames that do not, before it is trusted with a game.
{
  const veiled = new Map([["-1,0", WORDS.ore], ["1,0", WORDS.wool]]);
  const leaks = {
    "a terrain field": { hexes: [{ id: "-1,0", terrain: "ore", veiled: true }] },
    "a null pip field": { hexes: [{ id: "-1,0", pip: null }] },
    "an event": { feed: { events: [{ kind: "wayfarer", hexId: "-1,0", res: "ore" }] } },
    "a map by hex id": { board: { "-1,0": "ore" } },
    "a map of cells": { board: { "-1,0": { pip: 6 } } },
    "a list": { gains: [["1,0", "wool"]] },
    "a line of text": { type: "log", text: "Tide moves the wayfarer to the Mountains (-1,0)." },
    "the expanded wastes": { game: { variant: { kind: "expanded", wastes: [] } } },
    "a seed": { result: { game: { seed: 7 } } },
  };
  for (const [what, frame] of Object.entries(leaks)) assert.ok(leak(frame, veiled), `the check catches ${what}`);
  const clean = {
    "a veiled hex": { hexes: [{ id: "-1,0", q: -1, r: 0, blocked: false, veiled: true }, { id: "0,0", terrain: "ore", pip: 8 }] },
    "a public dock on a veiled hex": { vertices: [{ id: "-1.94,-1,0.5", hexes: ["-1,0"], harbor: "ore" }] },
    "a shown hex whose id ends like a veiled one": { type: "log", text: "Ore at -1,01 and wool at 11,0" },
    "another good": { events: [{ hexId: "-1,0", res: "wool" }] },
  };
  for (const [what, frame] of Object.entries(clean)) assert.equal(leak(frame, veiled), null, `the check passes ${what}`);
  console.log(`check: catches ${Object.keys(leaks).length} planted leaks and passes ${Object.keys(clean).length} clean frames`);
}

// The proof's own shared rule, from the owner's words and not from fog.mjs: what any seat's building or path touches.
function touched(view) {
  const corner = new Map(view.vertices.map((v) => [v.id, v.hexes]));
  const out = new Set(view.vertices.filter((v) => v.building).flatMap((v) => v.hexes));
  for (const e of view.edges) if (e.path) for (const h of corner.get(e.va)) if (corner.get(e.vb).includes(h)) out.add(h);
  return out;
}

const directory = mkdtempSync(path.join(tmpdir(), "emberisle-fog-frames-"));
const sockets = [];
let host, stderr = "";
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

function table([count, seed], i) {
  const code = `FRM${"ABCDEF"[i]}`;
  const deal = count > 4 ? createExpandedGame : createGame;
  const game = deal({ humans: [{ name: "Ember" }], bots: count - 1, seed, wayfarerMode: "on", numberTokens: "official" });
  assert.equal(game.players.length, count);
  const seats = game.players.map((p, n) => ({ id: `s${n}`, name: p.name.replace(/ \(bot\)$/, ""), color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}`, ...(p.kind === "bot" ? { bot: true } : {}) }));
  const variant = count > 4 ? "expanded" : "classic";
  writeFileSync(path.join(directory, `${code}.json`), JSON.stringify({ code, host: "s0", next: count, chat: [], chatSeq: 0, game, seats, shape: 3, savedAt: Date.now(), variant, wayfarerMode: "on", victoryTarget: 10, numberTokens: "official", fog: "on", revealedHexIds: [] }));
  // `bySeq`: the hexes each game.seq showed, which every socket must agree on. `moved`: hexes the wayfarer was moved onto.
  return { code, count, seed, truth: new Map(game.hexes.map((h) => [h.id, h])), start: game.robberHex, moved: new Set(), bySeq: new Map(), fewest: Infinity, most: 0 };
}

const kinds = new Map(); // frame types and feed event kinds seen before a win, over all six games

// The veiled hexes `ids`, each with the words for its true terrain.
const veil = (t, ids) => new Map(ids.map((id) => [id, WORDS[t.truth.get(id).terrain]]));

// A socket at table `t` that checks every frame as it lands. `won` resolves at its win frame and rejects at the first leak.
async function listen(t, who, hello, onState = () => {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}`);
  sockets.push(ws);
  const c = { who, ws, frames: 0, states: 0, veiled: veil(t, [...t.truth.keys()]) };
  c.won = new Promise((resolve, reject) => {
    ws.on("close", () => reject(Error(`${t.code} ${who}: closed before the win ${stderr}`)));
    ws.on("message", (raw) => {
      if (c.done) return;
      try {
        const m = JSON.parse(String(raw));
        c.done = m.type === "state" && m.game.phase === "over";
        if (c.done) win(t, c, m.game);
        else check(t, c, m);
        if (c.done) resolve();
        else if (m.type === "state" || m.type === "tradeOffer") onState(m);
      } catch (err) {
        c.done = true;
        reject(err);
      }
    });
  });
  c.won.catch(() => {});
  await once(ws, "open");
  ws.send(JSON.stringify({ type: "hello", code: t.code, ...hello }));
  return c;
}

function check(t, c, m) {
  const at = `${t.code} (seed ${t.seed}) ${c.who} frame ${c.frames} ${m.type}`;
  c.frames++;
  kinds.set(m.type, (kinds.get(m.type) ?? 0) + 1);
  for (const e of m.feed?.events ?? []) kinds.set(`feed ${e.kind}`, (kinds.get(`feed ${e.kind}`) ?? 0) + 1);
  if (m.type === "state") {
    c.states++;
    assert.equal(m.game.hexes.length, t.truth.size, `${at}: every hex is on the wire`);
    const shown = m.game.hexes.filter((h) => !h.veiled);
    for (const h of shown) assert.ok(h.terrain === t.truth.get(h.id).terrain && h.pip === t.truth.get(h.id).pip, `${at}: shown ${h.id} is the truth`);
    c.veiled = veil(t, m.game.hexes.filter((h) => h.veiled).map((h) => h.id));
    // Several bot turns can share one state, so a hex the wayfarer only passed through shows in the feed alone.
    if (m.feed) {
      assert.ok(m.feed.complete || m.feed.fromSeq === null, `${at}: the feed has every event since the last state`);
      for (const e of m.feed.events) if (e.hexId) t.moved.add(e.hexId);
    }
    if (m.game.robberHex !== t.start) t.moved.add(m.game.robberHex);
    const ids = shown.map((h) => h.id).sort().join(" ");
    assert.equal(t.bySeq.get(m.game.seq)?.ids ?? ids, ids, `${at}: every socket sees the same hexes at seq ${m.game.seq}`);
    t.bySeq.set(m.game.seq, { ids, touched: touched(m.game) });
    t.fewest = Math.min(t.fewest, shown.length);
    t.most = Math.max(t.most, shown.length);
  }
  const found = leak(m, c.veiled);
  assert.equal(found, null, `${at}: ${found}`);
}

function win(t, c, game) {
  assert.equal(game.hexes.length, t.truth.size);
  for (const h of game.hexes) assert.ok(!h.veiled && h.terrain === t.truth.get(h.id).terrain && h.pip === t.truth.get(h.id).pip, `${t.code} ${c.who}: the win frame shows ${h.id}`);
}

async function play(t) {
  const sent = { cid: 0, asked: null, answered: 0 };
  let seat, stamp;
  const send = (m) => seat.ws.send(JSON.stringify({ ...stamp, cid: `c${sent.cid++}`, ...m }));
  // The person's part: the timer plays the turns; the socket chats, asks the table once a turn and answers every other ask with Yes.
  const act = (m) => {
    if (m.type === "tradeOffer") {
      if (m.from !== "p0") send({ type: "tradeAnswer", tradeId: m.tradeId, yes: sent.answered++ % 2 === 0 });
      return;
    }
    stamp = m.actionStamp;
    const turn = `${m.game.turn}:${m.game.activation ?? ""}`;
    if (m.game.phase !== "main" || m.game.current !== m.you || m.game.role === "partner" || sent.asked === turn) return;
    const mine = m.game.players.find((p) => p.id === m.you).resources;
    const give = RESOURCES.find((r) => mine[r] > 0);
    if (!give) return;
    if (sent.asked === null) send({ type: "chat", text: "Good luck, all." });
    sent.asked = turn;
    send({ type: "tradeAsk", give: { [give]: 1 }, want: { [RESOURCES.find((r) => r !== give)]: 1 } });
  };
  // Nobody plays until the person sits, so both watchers see the first roll.
  const watcher = await listen(t, "watcher", { watch: true, caps: CAPS });
  const feed = await listen(t, "feed watcher", { watch: true, caps: [...CAPS, "feed"] });
  for (const c of [watcher, feed]) for (let n = 0; !c.states && !c.done && n < 1000; n++) await new Promise((r) => setTimeout(r, 10));
  seat = await listen(t, "seat", { secret: `${t.code}-p0`, caps: CAPS }, act);
  const all = [seat, watcher, feed];
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(Error(`${t.code} (seed ${t.seed}): no win in ${GAME_MS} ms, ${all.map((c) => `${c.who} ${c.frames}`).join(", ")} ${stderr}`)), GAME_MS); });
  await Promise.race([Promise.all(all.map((c) => c.won)), late]).finally(() => clearTimeout(timer));
  // Rule 3, once every socket has reported where the wayfarer went.
  for (const [seq, s] of t.bySeq) {
    const ids = new Set(s.ids.split(" ").filter(Boolean));
    for (const id of s.touched) assert.ok(ids.has(id), `${t.code} seq ${seq}: ${id} shows, a piece touches it`);
    for (const id of ids) assert.ok(s.touched.has(id) || t.moved.has(id), `${t.code} seq ${seq}: ${id} shows, but no piece touches it and the wayfarer never moved there`);
  }
  assert.equal(t.fewest, 0, `${t.code}: the game starts with every hex veiled`);
  for (const c of all) assert.ok(c.states > 20 && c.frames > c.states, `${t.code} ${c.who}: a whole game of states and other frames`);
  console.log(`seed ${t.seed}, ${t.count} seats: ${all.map((c) => `${c.who} ${c.frames} frames (${c.states} states)`).join(", ")}; ${t.most} of ${t.truth.size} hexes shown before the win`);
}

const tables = GAMES.map(table);
host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: {
    ...process.env, PORT: "0", ROOMS_DIR: directory, RESULTS_DIR: path.join(directory, "results"), PROFILES_DIR: path.join(directory, "profiles"), SAVE_MS: "200",
    BOT_ANSWER_MS: "0", PEOPLE_FIRST_MS: "0", OFFER_MS: "40", TURN_MS: "40", GRACE_MS: "600000", HOLD_MS: "600000", ACT_CAP: "100000", ACT_RATE: "100000",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
host.stderr.on("data", (d) => (stderr += d));
host.port = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error(`host startup timeout: ${stderr}`)), 15_000);
  host.once("exit", (code) => reject(Error(`host exit ${code}: ${stderr}`)));
  host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
});
try {
  await Promise.all(tables.map(play));
  // The sweep means nothing for a kind of frame no game sent.
  for (const k of ["log", "rolled", "chat", "tradeOffer", "tradeClosed", "feed wayfarer", "feed wayfarerFortune", "feed robbery", "feed ask"]) assert.ok(kinds.get(k) > 0, `some game sent a ${k}`);
  console.log(`kinds: ${[...kinds].sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  console.log("fog-frames-prove: ok");
} finally {
  for (const ws of sockets) ws.terminate();
}
process.exit(0);
