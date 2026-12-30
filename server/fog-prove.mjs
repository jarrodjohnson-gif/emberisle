// #2120: fog of war, over real sockets to a real host. #2124: one shared veil (owner rule 2026-12-10, "foggy until you
// or someone places there"): any seat's building or path reveals the hexes it touches for every seat and watcher.
// 1. A table opens with Fog On only when its creator asks and its page can draw veiled hexes. Bad values open nothing.
//    Every seat and a watcher hear `fog: "on"`. A page without the `fog` cap is refused at a fog table.
// 2. Through the roll-off and setup, every state a seat or watcher receives veils every hex no piece touches: no
//    `terrain` and no `pip` on the wire. Every hex A's pieces touch reaches B, C and a watcher revealed. A neighbour no
//    piece touches stays veiled for all. The one shared set is saved with the room.
// 3. A grant from a veiled hex keeps its seat and goods, and drops the hex and corner.
// 4. A wayfarer move onto a veiled hex reveals it for every seat and a watcher, and a restart keeps it.
// 5. The win lifts the fog: every seat and a watcher see every hex's terrain and pip, with no veil, and a watcher gets
//    no seed and no rng. A rematch keeps Fog On and starts with an empty set. A room saved without the field plays Off.
//    A room saved with one set per seat (#2122) loads as their union.
// 6. At an expanded five-seat fog table, no seat and no watcher gets the variant's wastes or token spiral, which name the
//    waste hexes and rebuild every pip.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createGame } from "../src/lib/game/board.ts";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";
import { veil } from "./fog.mjs";

const directory = mkdtempSync(path.join(tmpdir(), "emberisle-fog-"));
const sockets = [];
let host, stderr = "";
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const CAPS = ["expanded", "counter", "fog"];
const HUMANS = [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }];
const UPDATE = "Update Emberisle to join this table.";

async function start() {
  stderr = "";
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: directory, RESULTS_DIR: path.join(directory, "results"), PROFILES_DIR: path.join(directory, "profiles"), SAVE_MS: "20", TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", ACT_CAP: "1000", ACT_RATE: "1000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stderr.on("data", (d) => (stderr += d));
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error(`host startup timeout: ${stderr}`)), 10000);
    host.once("exit", (code) => { clearTimeout(timeout); reject(Error(`host exit ${code}: ${stderr}`)); });
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) { clearTimeout(timeout); resolve(Number(m[1])); } });
  });
}
async function stop() {
  for (const ws of sockets) ws.terminate();
  sockets.length = 0;
  if (host?.exitCode === null && host?.signalCode === null) { const exited = once(host, "exit"); host.kill("SIGTERM"); await exited; }
}

// A socket that keeps every message, and every state it ever received in `states`.
async function client(port, hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  sockets.push(ws);
  const c = { ws, inbox: [], states: [], state: null };
  ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.type === "state") { c.state = m; c.states.push(m); } c.inbox.push(m); });
  c.next = async (type, test = () => true) => {
    for (let i = 0; i < 500; i++) {
      const at = c.inbox.findIndex((m) => m.type === type && test(m));
      if (at >= 0) return c.inbox.splice(at, 1)[0];
      await wait(10);
    }
    throw Error(`timeout ${type}: ${JSON.stringify(c.inbox.slice(-3)).slice(0, 600)} ${stderr}`);
  };
  c.send = (m) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: crypto.randomUUID(), ...m }));
  await once(ws, "open");
  ws.send(JSON.stringify({ type: "hello", ...hello }));
  return c;
}
async function seated(port, hello) {
  const c = await client(port, hello);
  c.welcome = await c.next("welcome");
  return c;
}
const roomFile = (code) => path.join(directory, `${code}.json`);
async function saved(code, test) {
  for (let i = 0; i < 200; i++) {
    try { const s = JSON.parse(readFileSync(roomFile(code), "utf8")); if (test(s)) return s; } catch {}
    await wait(20);
  }
  throw Error(`save timeout ${code}`);
}

// The proof's own reveal rule, written from the design and not from fog.mjs: a seat's building or path reveals the
// hexes it touches and every axial neighbour of those, plus any hex it moved the wayfarer onto (`extra`).
function expected(full, view, pid, extra = []) {
  const at = new Map(full.hexes.map((h) => [h.id, h]));
  const corner = new Map(view.vertices.map((v) => [v.id, v]));
  const touched = new Set();
  for (const v of view.vertices) if (v.building?.playerId === pid) v.hexes.forEach((h) => touched.add(h));
  for (const e of view.edges) if (e.path === pid) corner.get(e.va).hexes.filter((h) => corner.get(e.vb).hexes.includes(h)).forEach((h) => touched.add(h));
  const out = new Set([...touched, ...extra]);
  for (const id of touched) {
    const a = at.get(id);
    for (const b of full.hexes) if (Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r)) === 1) out.add(b.id);
  }
  return out;
}
// The proof's own shared rule (#2124), written from the owner's words and not from fog.mjs: every hex that any seat's
// building or path touches, plus any hex the wayfarer was moved onto (`extra`). Neighbours are not revealed.
function shared(view, extra = []) {
  const corner = new Map(view.vertices.map((v) => [v.id, v]));
  const out = new Set(extra);
  for (const v of view.vertices) if (v.building) v.hexes.forEach((h) => out.add(h));
  for (const e of view.edges) if (e.path) corner.get(e.va).hexes.filter((h) => corner.get(e.vb).hexes.includes(h)).forEach((h) => out.add(h));
  return out;
}
// One state as a seat got it: every hex outside `seen` carries no terrain and no pip; every hex inside it is the truth.
let checked = 0;
function check(tag, view, full, seen) {
  assert.equal(view.hexes.length, full.hexes.length, `${tag}: every hex is on the wire`);
  for (const h of view.hexes) {
    const f = full.hexes.find((x) => x.id === h.id);
    if (seen.has(h.id)) {
      assert.equal(h.terrain, f.terrain, `${tag}: revealed ${h.id} shows its terrain`);
      assert.equal(h.pip, f.pip, `${tag}: revealed ${h.id} shows its pip`);
      assert.ok(!("veiled" in h), `${tag}: revealed ${h.id} is not veiled`);
    } else {
      assert.deepEqual(Object.keys(h).sort(), ["blocked", "id", "q", "r", "veiled"], `${tag}: veiled ${h.id} has no terrain or pip`);
      assert.equal(h.veiled, true);
    }
  }
  for (const g of view.lastProduction ?? []) assert.ok(g.hex === undefined || seen.has(g.hex), `${tag}: no grant names a veiled hex`);
  assert.ok(view.vertices.filter((v) => v.harbor).length > 0, `${tag}: docks stay on the wire`);
  assert.ok(!("revealedHexIds" in view) && !("seed" in view), `${tag}: no reveal sets or seed on the wire`);
  checked++;
}

// A fog room file at `phase`, with p0's outpost on corner `home`.
function fogRoom(code, phase, { fog = "on", home } = {}) {
  const game = createGame({ humans: HUMANS, bots: 0, seed: 91, wayfarerMode: "on", numberTokens: "official" });
  game.rollOff = null; game.current = "p0"; game.log = []; game.phase = phase; game.setupIndex = 99;
  if (home) game.vertices.find((v) => v.id === home).building = { playerId: "p0", kind: "outpost" };
  if (phase === "robber") game.dice = [3, 4];
  if (phase === "over") game.winner = "p0";
  const seats = HUMANS.map((h, i) => ({ id: `s${i}`, name: h.name, color: PLAYER_COLORS[i], ready: false, pid: `p${i}`, secret: `fixture-${code}-${i}` }));
  const room = { code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 3, savedAt: Date.now(), wayfarerMode: "on", victoryTarget: 10, numberTokens: "official", ...(fog ? { fog, revealedHexIds: {} } : {}) };
  writeFileSync(roomFile(code), JSON.stringify(room));
  return room;
}
const rejoin = (port, code, i, caps = CAPS) => seated(port, { code, secret: `fixture-${code}-${i}`, caps });

try {
  let port = await start();

  // 1. Opening and joining.
  const old = await client(port, { name: "Old", fog: "on", caps: ["expanded", "counter"] });
  assert.equal((await old.next("error")).message, UPDATE, "a page without the fog cap cannot open a fog table");
  for (const bad of ["yes", "On", "", null, 1, true]) {
    const c = await client(port, { name: "Odd", fog: bad, caps: CAPS });
    assert.equal((await c.next("error")).message, "Choose Fog of war On or Off.", `${JSON.stringify(bad)} is refused`);
  }
  const plain = await seated(port, { name: "Plain", caps: CAPS });
  assert.ok(!("fog" in plain.welcome), "a table opened without the field is Off and says nothing");
  const a = await seated(port, { name: "Ember", fog: "on", caps: CAPS });
  const code = a.welcome.code;
  assert.equal(a.welcome.fog, "on", "the host hears Fog On");
  const oldGuest = await client(port, { code, name: "Old", caps: ["expanded", "counter"] });
  assert.equal((await oldGuest.next("error")).message, UPDATE, "a page without the fog cap cannot sit at a fog table");
  const b = await seated(port, { code, name: "Tide", caps: CAPS });
  const c = await seated(port, { code, name: "Pine", caps: CAPS });
  for (const p of [a, b, c]) assert.equal((await p.next("seats", (m) => m.seats.length === 3)).fog, "on", "every seat list says Fog On");
  assert.equal(b.welcome.fog, "on", "a guest hears Fog On");
  assert.equal((await saved(code, (s) => s.seats.length === 3)).fog, "on", "the lobby is saved with Fog On");
  console.log(`open: Fog On (${code}) opens only for a page with the fog cap; 6 bad values and an old page are refused; no field opens Off (${plain.welcome.code}); every seat hears it`);

  // 2. Roll-off and setup, every state checked.
  for (const p of [a, b, c]) p.send({ type: "ready", value: true });
  await a.next("seats", (m) => m.seats.length === 3 && m.seats.every((s) => s.ready));
  a.send({ type: "start" });
  for (const p of [a, b, c]) await p.next("state");
  const full = (await saved(code, (s) => s.game)).game;
  const watcher = await seated(port, { code, watch: true, caps: CAPS });
  assert.equal(watcher.welcome.fog, "on", "a watcher hears Fog On");
  await watcher.next("state");
  const seats = [a, b, c];
  const pidOf = (p) => p.state.you;
  let aGrew = 0, lastA = 0;
  for (let step = 0; step < 200; step++) {
    const g = a.state.game;
    if (g.phase !== "rollOff" && !g.phase.startsWith("setup")) break;
    const mover = seats.find((p) => p.state.legal.actions.includes("roll") || p.state.legal.outpost.length || p.state.legal.path.length);
    if (!mover) { await wait(20); continue; }
    const l = mover.state.legal;
    const seq = mover.state.game.seq;
    if (l.actions.includes("roll")) mover.send({ type: "roll" });
    // Seats settle apart: A in the middle of its list, B at the end, C at the start.
    else if (l.outpost.length) mover.send({ type: "place", kind: "outpost", id: l.outpost[mover === a ? l.outpost.length >> 1 : mover === b ? l.outpost.length - 1 : 0] });
    else mover.send({ type: "place", kind: "path", id: l.path[0] });
    for (const p of seats) await p.next("state", (m) => m.game.seq > seq);
    const aSeen = a.state.game.hexes.filter((h) => !h.veiled).length;
    if (aSeen > lastA) aGrew++;
    lastA = aSeen;
  }
  assert.ok(!a.state.game.phase.startsWith("setup"), "setup finished");
  for (const p of seats) for (const [i, s] of p.states.entries()) check(`${pidOf(p)} state ${i}`, s.game, full, shared(s.game));
  for (const [i, s] of watcher.states.entries()) check(`watcher state ${i}`, s.game, full, shared(s.game));
  const seenBy = (p) => new Set(p.state.game.hexes.filter((h) => !h.veiled).map((h) => h.id));
  const onlyB = [...seenBy(b)].filter((id) => !seenBy(a).has(id));
  assert.deepEqual(onlyB, [], "A sees every hex B revealed");
  for (const id of onlyB) assert.ok(a.state.game.hexes.find((h) => h.id === id).veiled, `A gets ${id}, revealed only by B, veiled`);
  assert.ok(aGrew >= 2, `A's builds grew its reveal set (${aGrew} times)`);
  const afterSetup = await saved(code, (s) => s.game?.phase === a.state.game.phase && (s.revealedHexIds ?? []).length === seenBy(a).size);
  assert.deepEqual(new Set(afterSetup.revealedHexIds), seenBy(a), "the table's saved reveal set is what A sees");
  // #2124: what A's pieces touch, and no other seat's, reaches B, C and a watcher revealed.
  const touchedBy = (view, pid) => shared({ vertices: view.vertices.map((v) => (v.building?.playerId === pid ? v : { ...v, building: null })), edges: view.edges.filter((e) => e.path === pid) });
  const wNow = (await watcher.next("state", (m) => m.game.seq >= a.state.game.seq)).game;
  const aOnly = [...touchedBy(a.state.game, pidOf(a))].filter((id) => !touchedBy(a.state.game, pidOf(b)).has(id) && !touchedBy(a.state.game, pidOf(c)).has(id));
  assert.ok(aOnly.length > 0, "A's pieces touch hexes no other seat's touch");
  for (const [who, view] of [["B", b.state.game], ["C", c.state.game], ["watcher", wNow]]) for (const id of aOnly) {
    const h = view.hexes.find((x) => x.id === id), f = full.hexes.find((x) => x.id === id);
    assert.ok(!h.veiled && h.terrain === f.terrain && h.pip === f.pip, `${who} sees ${id}, which only A's pieces touch`);
  }
  // #2124: a neighbour of a touched hex that no piece touches stays veiled for every seat and the watcher.
  const touchedNow = shared(a.state.game);
  const adjacent = (x, y) => Math.max(Math.abs(x.q - y.q), Math.abs(x.r - y.r), Math.abs(x.q + x.r - y.q - y.r)) === 1;
  const near = full.hexes.filter((h) => !touchedNow.has(h.id) && full.hexes.some((t) => touchedNow.has(t.id) && adjacent(t, h)));
  assert.ok(near.length > 0, "some neighbours of touched hexes are untouched");
  for (const [who, view] of [...seats.map((p) => [pidOf(p), p.state.game]), ["watcher", wNow]]) for (const h of near) assert.ok(view.hexes.find((x) => x.id === h.id).veiled, `${who} gets untouched neighbour ${h.id} veiled`);
  console.log(`shared: ${aOnly.length} hexes only A's pieces touch reach B, C and a watcher revealed; ${near.length} untouched neighbours stay veiled for all`);
  const sizes = seats.map((p) => `${pidOf(p)} ${seenBy(p).size}/${full.hexes.length}`).join(", ");
  console.log(`setup: ${checked} states checked; revealed ${sizes}; A's set grew ${aGrew} times; ${onlyB.length} hexes only B revealed reach A veiled; a watcher saw the same shared reveals`);

  // 3. A grant from a veiled hex.
  const grants = { hexes: [{ id: "0,0", q: 0, r: 0, terrain: "ore", pip: 8, blocked: false }, { id: "1,0", q: 1, r: 0, terrain: "wool", pip: 5, blocked: false }], lastProduction: [{ hex: "0,0", player: "p1", res: "ore", n: 1, vertex: "v1" }, { hex: "1,0", player: "p0", res: "wool", n: 2, vertex: "v2" }] };
  const masked = veil(grants, new Set(["1,0"]));
  assert.deepEqual(masked.lastProduction, [{ player: "p1", res: "ore", n: 1 }, { hex: "1,0", player: "p0", res: "wool", n: 2, vertex: "v2" }], "a veiled grant keeps only its seat and goods");
  assert.deepEqual(masked.hexes[0], { id: "0,0", q: 0, r: 0, blocked: false, veiled: true });
  assert.equal(veil(grants, null), grants, "an Off table masks nothing");
  console.log("grants: a grant from a veiled hex keeps its seat and goods and drops its hex and corner");

  // 4. The wayfarer. p0 has one outpost; it moves the wayfarer onto a hex none of its pieces reveal.
  const probe = fogRoom("WAYF", "robber");
  const home = probe.game.vertices.find((v) => v.hexes.length === 3).id;
  const room = fogRoom("WAYF", "robber", { home });
  const homeSeen = expected(room.game, room.game, "p0");
  const far = room.game.hexes.find((h) => !homeSeen.has(h.id) && h.id !== room.game.robberHex && h.terrain !== "waste");
  await stop();
  port = await start();
  const w = await Promise.all([0, 1, 2].map((i) => rejoin(port, "WAYF", i)));
  for (const p of w) await p.next("state");
  const ww = await seated(port, { code: "WAYF", watch: true, caps: CAPS });
  assert.ok((await ww.next("state")).game.hexes.find((h) => h.id === far.id).veiled, "the target starts veiled for a watcher");
  assert.ok(w[0].state.game.hexes.find((h) => h.id === far.id).veiled, "the target starts veiled for p0");
  w[0].send({ type: "rob", hexId: far.id, stealFrom: null });
  for (const p of w) await p.next("state", (m) => m.game.robberHex === far.id);
  const moved = w[0].state.game.hexes.find((h) => h.id === far.id);
  assert.equal(moved.terrain, far.terrain, "p0 now sees the hex it moved onto");
  assert.equal(moved.pip, far.pip);
  for (const p of w.slice(1)) assert.equal(p.state.game.hexes.find((h) => h.id === far.id).terrain, far.terrain, `${p.state.you} sees it too`);
  check("p0 after the move", w[0].state.game, room.game, shared(w[0].state.game, [far.id]));
  for (const p of w.slice(1)) check(`${p.state.you} after the move`, p.state.game, room.game, shared(p.state.game, [far.id]));
  await saved("WAYF", (s) => s.revealedHexIds?.includes(far.id));
  const wwMoved = (await ww.next("state", (m) => m.game.robberHex === far.id)).game.hexes.find((h) => h.id === far.id);
  assert.ok(wwMoved.terrain === far.terrain && wwMoved.pip === far.pip, "a watcher sees the wayfarer reveal too");
  assert.ok(Array.isArray(JSON.parse(readFileSync(roomFile("WAYF"), "utf8")).revealedHexIds), "the room saves one shared set");
  await stop();
  port = await start();
  const back = await rejoin(port, "WAYF", 0);
  await back.next("state");
  assert.equal(back.state.game.hexes.find((h) => h.id === far.id).terrain, far.terrain, "a restart keeps the wayfarer reveal");
  const back2 = await rejoin(port, "WAYF", 2);
  assert.equal((await back2.next("state")).game.hexes.find((h) => h.id === far.id).terrain, far.terrain, "after a restart p2 sees the wayfarer reveal too");
  const tooOld = await client(port, { code: "WAYF", secret: "fixture-WAYF-1", caps: ["expanded", "counter"] });
  assert.equal((await tooOld.next("error")).message, UPDATE, "an old page cannot rejoin a fog table");
  console.log(`wayfarer: p0 moved onto veiled ${far.id} and every seat sees it; a restart keeps it`);

  // 5. The win lifts the fog, then a rematch and legacy rooms.
  fogRoom("REFG", "over");
  fogRoom("LEGF", "main", { fog: null });
  const mig = fogRoom("MIGF", "main");
  const [mx, my] = mig.game.hexes.filter((h) => h.id !== mig.game.robberHex).map((h) => h.id);
  writeFileSync(roomFile("MIGF"), JSON.stringify({ ...mig, revealedHexIds: { p0: [mx], p1: [my, 7], p2: "bad" } }));
  await stop();
  port = await start();
  const r = await Promise.all([0, 1, 2].map((i) => rejoin(port, "REFG", i)));
  for (const p of r) await p.next("state");
  const lifted = (hexes) => hexes.length > 0 && hexes.every((h) => typeof h.terrain === "string" && "pip" in h && !("veiled" in h));
  for (const p of r) assert.ok(lifted(p.state.game.hexes), "the win lifts the fog for a seat");
  const rw = await seated(port, { code: "REFG", watch: true, caps: CAPS });
  const won = await rw.next("state");
  assert.ok(lifted(won.game.hexes), "the win lifts the fog for a watcher");
  assert.ok(!("seed" in won.game) && !("rng" in won.game), "the win lifts the fog for a watcher");
  assert.ok(!("seed" in won.game) && !("rng" in won.game), "a watcher gets no seed and no rng");
  console.log("win: the win lifts the fog for every seat and a watcher");
  r[0].send({ type: "again" });
  for (const p of r) await p.next("state", (m) => m.game.phase !== "over");
  const next = await saved("REFG", (s) => s.game.phase !== "over" && s.game.seed !== 91);
  assert.equal(next.fog, "on", "a rematch keeps Fog On");
  assert.ok(Object.values(next.revealedHexIds).every((ids) => ids.length === 0), "a rematch starts with empty reveal sets");
  assert.deepEqual(next.revealedHexIds, [], "a rematch starts with an empty shared set");
  for (const p of r) check(`${p.state.you} rematch`, p.state.game, next.game, new Set());
  const legacy = await Promise.all([0, 1, 2].map((i) => rejoin(port, "LEGF", i, [])));
  for (const p of legacy) {
    assert.ok(!("fog" in p.welcome), "a legacy room says nothing of fog");
    const s = (await p.next("state")).game;
    assert.ok(s.hexes.every((h) => typeof h.terrain === "string" && !("veiled" in h)), "a legacy room plays Off: every hex shows");
  }
  await wait(100);
  assert.ok(!("fog" in JSON.parse(readFileSync(roomFile("LEGF"), "utf8"))), "a legacy room is saved with no fog field");
  const m2 = (await (await rejoin(port, "MIGF", 2)).next("state")).game;
  for (const id of [mx, my]) assert.equal(m2.hexes.find((h) => h.id === id).terrain, mig.game.hexes.find((h) => h.id === id).terrain, `p2 sees ${id} from a per-seat save`);
  assert.deepEqual((await saved("MIGF", (s) => Array.isArray(s.revealedHexIds))).revealedHexIds, [mx, my].sort(), "a per-seat save loads as the union of its string ids");
  console.log(`migrate: a room saved with one set per seat loads as their union (${mx}, ${my}) for every seat`);
  console.log("rematch: Fog On is kept and every seat starts all veiled; a room saved without the field plays Off for a page with no fog cap");
  // 6. An expanded fog table.
  const xs = [await seated(port, { name: "Ember", fog: "on", variant: "expanded", caps: CAPS })];
  const xcode = xs[0].welcome.code;
  for (const name of ["Tide", "Pine", "Moss", "Flint"]) xs.push(await seated(port, { code: xcode, name, caps: CAPS }));
  for (const p of xs) p.send({ type: "ready", value: true });
  await xs[0].next("seats", (m) => m.seats.length === 5 && m.seats.every((s) => s.ready));
  xs[0].send({ type: "start" });
  for (const p of xs) await p.next("state");
  const xfull = (await saved(xcode, (s) => s.game)).game;
  assert.ok(xfull.variant.wastes.length === 2 && xfull.variant.spiral, "the host's expanded game has wastes and a spiral");
  const xwatch = await seated(port, { code: xcode, watch: true, caps: CAPS });
  await xwatch.next("state");
  for (const [who, view] of [...xs.map((p) => [p.state.you, p.state.game]), ["watcher", xwatch.state.game]]) {
    assert.ok(view.variant?.kind === "expanded", `${who}: the view is still the expanded island`);
    assert.ok(!("wastes" in view.variant) && !("spiral" in view.variant), `${who}: no wastes or spiral reach the seat: ${JSON.stringify(view.variant)}`);
    check(`expanded ${who}`, view, xfull, who === "watcher" ? new Set() : expected(xfull, view, who));
  }
  console.log(`expanded: ${xs.length} seats and a watcher at ${xcode} get the variant without wastes or spiral, every hex veiled`);
  console.log(`fog-prove: ok (${checked} states checked)`);
} finally {
  await stop();
}
