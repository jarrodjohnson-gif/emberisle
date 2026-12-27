// #2344: seated sockets send random and malformed messages of every type the host accepts. With a fixed seed, at a started
// classic table (two scripted seats, a bot and a watcher), a started six-seat expanded table and a started fog table, each
// type is sent 200 times from a seat that is not on turn (and the watcher), and 200 times from the seat on turn. After each
// batch:
// 1. the host process is alive, logged no handler failure ("message failed"), and still answers a fresh `hello`;
// 2. every state that came after a message from the seat not on turn, or after any message that is not a legal action,
//    has the same game.seq and the same hands as before it;
// 3. every socket that was open is still open, unless the host closed it with its own documented refusal (maxPayload, 1009);
// 4. after the run, every room file on disk parses.
// "Legal" is the proof's own reading of the host's rules, not host.mjs: a fresh action envelope (cid, turn, baseSeq,
// connection, as freshAction documents it) and well-formed fields that the host's own `legal` lists allow.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { RESOURCES } from "../src/lib/game/types.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { SOUNDBOARD } from "./chat.mjs";
import { PROFILE_TYPES } from "./profile-protocol.mjs";
import { TTT_TYPES } from "./tictactoe.mjs";

const SEED = 2344;
const PER_BATCH = 200;
const PREP = 25;
// A prep before a roll or a pass ends a turn. At the expanded table five bots play after each, so it gets fewer, and its
// game runs to the last type without ending.
const TURN_PREP = { C: 20, X: 4, F: 10 };
const started = performance.now();

// Every message type the host reads, and where it comes from.
const HANDLE_TYPES = [
  // server/host.mjs handle(), before any table: health, a seat's card read, and the seatless frames.
  "healthPing", "tableProfileCard", "list", "peek", "create", "join", "hello",
  // server/host.mjs handle(), at a table.
  "leave", "setWayfarerMode", "chat", "react", "sound", "need", "setVictoryTarget", "setNumberTokens", "ready", "wantAgain",
  "rename", "addBot", "removeBot", "start", "again", "turnExtensionAsk", "turnExtensionAnswer", "tradeCounter",
  "tradeCounterAnswer", "tradeCounterCancel", "tradeAsk", "tradeAnswer", "tradeCancel",
];
// server/host.mjs toAction(): the game intents that reach rules.ts.
const ACTION_TYPES = ["roll", "place", "buy", "play", "rob", "discard", "tradeBank", "pass"];
// PROFILE_TYPES from server/profile-protocol.mjs and TTT_TYPES from server/tictactoe.mjs, read from the modules themselves.
const TYPES = [...HANDLE_TYPES, ...ACTION_TYPES, ...PROFILE_TYPES, ...TTT_TYPES];
if (new Set(TYPES).size !== TYPES.length) throw Error("a type is listed twice");

// The fields each handler reads (msg.<field> in host.mjs, profile-protocol.mjs, tictactoe.mjs and turn-extension.mjs).
const PROFILE_FIELDS = ["id", "login", "pin", "pinConfirm", "currentPin", "newPin", "newPinConfirm", "displayName", "catchphrase", "backupColor", "winSongId", "recoveryCode", "recoverySetAt", "profileId", "before", "after", "game", "profile"];
const FIELDS = {
  healthPing: ["nonce"], tableProfileCard: ["id", "profileId"], list: [], peek: ["code"],
  create: ["name", "proto", "caps", "variant", "fog", "visibility", "credential", "hostTags", "color"],
  join: ["code", "name", "proto", "caps", "color", "credential"],
  hello: ["code", "name", "proto", "caps", "secret", "watch", "credential", "color", "feed"],
  leave: [], setWayfarerMode: ["value"], chat: ["text"], react: ["emote", "to"], sound: ["id"], need: ["kinds"],
  setVictoryTarget: ["value"], setNumberTokens: ["value"], ready: ["value"], wantAgain: ["value"], rename: ["name"],
  addBot: [], removeBot: ["id"], start: [], again: ["choice"], turnExtensionAsk: ["target", "key"],
  turnExtensionAnswer: ["voteId", "yes"], tradeCounter: ["tradeId", "give", "want"],
  tradeCounterAnswer: ["tradeId", "counterId", "yes"], tradeCounterCancel: ["tradeId", "counterId"], tradeAsk: ["give", "want"],
  tradeAnswer: ["tradeId", "yes", "accept"], tradeCancel: ["tradeId"],
  roll: [], place: ["kind", "id"], buy: [], play: ["card", "hexId", "stealFrom", "ids", "resources", "resource"],
  rob: ["hexId", "stealFrom"], discard: ["cards", "resources"], tradeBank: ["give", "take", "want", "count"], pass: [],
  ...Object.fromEntries([...PROFILE_TYPES].map((t) => [t, PROFILE_FIELDS])),
  tttInvite: ["to"], tttAnswer: ["id", "yes"], tttMove: ["id", "cell"], tttAgain: ["id"], tttClose: ["id"],
};
const ALL_FIELDS = [...new Set(Object.values(FIELDS).flat())];
for (const t of TYPES) if (!FIELDS[t]) throw Error(`no field list for ${t}`);

// Mulberry32: one fixed stream for every message, so a failure replays.
let seed = SEED >>> 0;
function rand() {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rand() * list.length)];
const chance = (p) => rand() < p;

const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-proto-fuzz-"));
const sockets = [];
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

const LONG = "x".repeat(10 * 1024);
host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL(".", import.meta.url),
  env: {
    ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: path.join(ROOMS_DIR, "results"), PROFILES_DIR: path.join(ROOMS_DIR, "profiles"),
    // Raised as net-prove does, so the action bucket never hides a handler; no timer moves the game during a batch.
    ACT_RATE: "1000000", ACT_CAP: "1000000", SAVE_MS: "20", TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000",
    LOBBY_HOLD_MS: "600000", OPEN_IP_CAP: "20", BOT_ANSWER_MS: "5", PEOPLE_FIRST_MS: "30",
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

// Any message on any socket wakes every waiter, which then checks its own condition.
let wake = [];
const tick = () => { const w = wake; wake = []; for (const r of w) r(); };
async function until(cond, what, ms = 10000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) fail(`timed out: ${typeof what === "function" ? what() : what}`);
    await new Promise((r) => { wake.push(r); setTimeout(r, 25); });
  }
}

async function waitFor(cond, ms) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) return false;
    await new Promise((r) => { wake.push(r); setTimeout(r, 25); });
  }
  return true;
}

const CAPS = ["expanded", "counter", "fog"];
let messagesSent = 0;
function client(name) {
  const ws = new WebSocket(url);
  const c = { name, ws, inbox: [], state: null, seats: null, welcome: null, closed: null, offer: null, counters: new Map(), ledger: [] };
  sockets.push(c);
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    c.inbox.push(m);
    if (m.type === "welcome") c.welcome = m;
    if (m.type === "seats") c.seats = m.seats;
    if (m.type === "state") c.state = m;
    if (m.type === "tradeOffer") { c.offer = m; c.counters.clear(); }
    if (m.type === "tradeClosed" && c.offer?.tradeId === m.tradeId) c.offer = null;
    if (m.type === "tradeCounter") c.counters.set(m.counterId, m);
    if (m.type === "tradeCounterClosed") c.counters.delete(m.counterId);
    tick();
  });
  ws.on("close", (code) => { c.closed = { code }; tick(); });
  c.raw = (m) => { messagesSent++; ws.send(JSON.stringify(m)); };
  c.send = (m) => c.raw({ ...c.state?.actionStamp, cid: `ok-${messagesSent}`, ...m });
  c.opened = once(ws, "open");
  return c;
}
async function seated(name, hello) {
  const c = client(name);
  await c.opened;
  c.raw({ type: "hello", name, proto: PROTO, caps: CAPS, ...hello });
  await until(() => c.welcome || c.inbox.some((m) => m.type === "error"), `${name} welcome`);
  if (!c.welcome) fail(`${name} was not seated`, c.inbox);
  return c;
}
const pidOf = (c) => c.state?.you;
const g = (c) => c.state.game;
const onTurn = (c) => {
  if (!c.state || g(c).phase === "over") return false;
  const l = c.state.legal;
  return l.actions.length > 0 || l.outpost.length > 0 || l.path.length > 0 || l.stronghold.length > 0 || l.wayfarer.length > 0 || l.discard > 0;
};

// A table: its scripted seats, its watcher, and the host seat (which may add bots and start).
async function table(label, open, guests, bots) {
  const lead = await seated(`${label}A`, open);
  const code = lead.welcome.code;
  const seats = [lead];
  for (let i = 0; i < guests; i++) seats.push(await seated(`${label}${"BCDEF"[i]}`, { code }));
  const size = seats.length + bots;
  for (let i = 0; i < bots; i++) lead.raw({ type: "addBot" });
  await until(() => lead.seats?.length === size, `${label} bots`);
  for (const c of seats) c.raw({ type: "ready", value: true });
  await until(() => lead.seats.every((s) => s.ready), `${label} ready`);
  lead.raw({ type: "start" });
  await until(() => seats.every((c) => c.state), `${label} start`);
  const t = { label, code, seats, watcher: null, pending: false };
  return t;
}

// Roll-off and setup by the host's own legal lists, so the fuzz meets the main game.
async function setup(t) {
  for (let step = 0; step < 400; step++) {
    const lead = t.seats[0];
    if (!["rollOff", "setupSettle", "setupRoad"].includes(g(lead).phase)) return;
    const mover = t.seats.find(onTurn);
    if (!mover) { await until(() => t.seats.some(onTurn) || !["rollOff", "setupSettle", "setupRoad"].includes(g(lead).phase), `${t.label} setup turn`); continue; }
    const l = mover.state.legal;
    const seq = g(mover).seq;
    if (l.actions.includes("roll")) mover.send({ type: "roll" });
    // Spread by step, not by the fuzz stream, so the stream does not depend on how long setup took.
    else if (l.outpost.length) mover.send({ type: "place", kind: "outpost", id: l.outpost[(step * 7) % l.outpost.length] });
    else mover.send({ type: "place", kind: "path", id: l.path[step % l.path.length] });
    await until(() => g(mover).seq > seq, `${t.label} setup step ${step}`);
  }
  fail(`${t.label} setup did not end`);
}

// Brings a table to a calm turn: no open offer, no discard owed, and a scripted seat on turn. Returns that seat. Unless
// `type` is rob, a wayfarer move owed is made too, so the batch meets the roll and main phases.
async function settle(t, type) {
  let tries = 0;
  for (let i = 0; i < 400; i++) {
    const lead = t.seats[0];
    if (g(lead).phase === "over") return null;
    const offer = t.seats.find((c) => c.offer)?.offer;
    const owing = t.seats.find((c) => c.state.legal.discard > 0);
    if (owing) {
      const need = owing.state.legal.discard;
      const mine = g(owing).players.find((p) => p.id === pidOf(owing)).resources;
      const bag = {};
      let left = need;
      for (const r of RESOURCES) { const n = Math.min(left, mine[r]); if (n) bag[r] = n; left -= n; }
      const seq = g(owing).seq;
      owing.send({ type: "discard", resources: bag });
      await until(() => g(owing).seq > seq, `${t.label} settle discard`);
      continue;
    }
    if (offer) {
      const asker = t.seats.find((c) => pidOf(c) === offer.from);
      if (asker) asker.send({ type: "tradeCancel", tradeId: offer.tradeId });
      else for (const c of t.seats) c.send({ type: "tradeAnswer", tradeId: offer.tradeId, yes: false });
      // A bot's offer goes out before the state of its turn, so an answer sent on the older stamp is refused: answer again.
      if (!(await waitFor(() => t.seats.every((c) => c.offer?.tradeId !== offer.tradeId), 300)) && ++tries > 50) {
        fail(`${t.label} settle offer`, { offer, seats: t.seats.map((c) => ({ you: pidOf(c), current: g(c).current, phase: g(c).phase, tail: c.inbox.slice(-8).map((m) => `${m.type}:${m.message ?? m.tradeId ?? ""}`) })) });
      }
      continue;
    }
    const mover = t.seats.find(onTurn);
    if (mover && g(mover).current === pidOf(mover) && g(mover).phase === "robber" && type !== "rob") {
      const hexId = mover.state.legal.wayfarer[0];
      const seq = g(mover).seq;
      mover.send({ type: "rob", hexId, stealFrom: mover.state.legal.steal[hexId]?.[0] ?? null });
      await until(() => g(mover).seq > seq, `${t.label} settle wayfarer`);
      continue;
    }
    if (mover && g(mover).current === pidOf(mover)) return mover;
    await until(() => t.seats.some((c) => c.offer || c.state.legal.discard > 0 || (onTurn(c) && g(c).current === pidOf(c))) || g(lead).phase === "over", () => `${t.label} settle turn ${JSON.stringify({ phase: g(lead).phase, current: g(lead).current, you: pidOf(lead), role: g(lead).role, legal: lead.state.legal, offer: lead.offer, tail: lead.inbox.slice(-4).map((m) => m.type + ":" + (m.message ?? "")) })}`);
  }
  fail(`${t.label} did not settle`);
}

// --- The fuzz values ---------------------------------------------------------------------------------------------------
let longUsed = false;
function ids(c) {
  const game = g(c);
  const l = c.state.legal;
  return {
    seat: (c.seats ?? []).map((s) => s.id).concat(c.welcome?.you ?? []),
    pid: game.players.map((p) => p.id),
    hex: game.hexes.map((h) => h.id),
    vertex: game.vertices.map((v) => v.id),
    edge: game.edges.map((e) => e.id),
    legal: [...l.outpost, ...l.path, ...l.stronghold, ...l.wayfarer],
    trade: [c.offer?.tradeId, ...c.counters.keys()].filter(Boolean),
  };
}
const WORDS = [...RESOURCES, "knight", "road", "plenty", "monopoly", "vp", "outpost", "path", "stronghold", "dismiss", "bots", "classic", "expanded", "official", "random", "on", "off", "open", "private", ...SOUNDBOARD.keys(), "😠", "🔥", "🐑"];
const FAKE = ["p99", "s99", "h999", "v-1", "e:0:0", "t0-0", "t99-1", "ZZZZ", "", " ", "\u0000\u0007", "🔥🔥🔥", "__proto__", "constructor", "toString"];
function real(c) {
  const k = ids(c);
  const pool = pick([k.seat, k.pid, k.hex, k.vertex, k.edge, k.legal, k.legal, k.trade, WORDS]);
  return pool.length ? pick(pool) : pick(WORDS);
}
function value(c, depth = 0) {
  const kind = Math.floor(rand() * 11);
  switch (kind) {
    case 0: return null;
    case 1: return pick([-1, -0.5, 0.5, 2.5, -0, 0, 1, 2, 3, 7, 10, 1e308, -1e308, Number.MAX_SAFE_INTEGER + 2]);
    case 2: return pick(["NaN", "Infinity", "-1", "1e308", "0x10", "true", "null"]);
    case 3:
      if (longUsed) return pick(FAKE);
      longUsed = true;
      return LONG;
    case 4: return depth > 2 ? [] : Array.from({ length: Math.floor(rand() * 4) }, () => value(c, depth + 1));
    case 5: {
      if (depth > 2) return {};
      const o = {};
      for (let i = Math.floor(rand() * 4); i > 0; i--) o[pick([...RESOURCES, ...RESOURCES, "a", "__proto__", "constructor", "length", "0"])] = value(c, depth + 1);
      return o;
    }
    // A bag the trade and discard checks could take: real goods, small whole numbers, or not.
    case 6: return Object.fromEntries(RESOURCES.filter(() => chance(0.4)).map((r) => [r, pick([0, 1, 1, 2, -1, 0.5, "1", 9])]));
    case 7: return pick([true, false]);
    case 8: case 9: return real(c);
    default: return pick(FAKE);
  }
}
const SEAT_ONLY = new Set([...PROFILE_TYPES, ...TTT_TYPES]);
function fuzz(c, type) {
  longUsed = false;
  const msg = { type };
  const fields = [...FIELDS[type]];
  if (chance(0.3)) fields.push(pick(ALL_FIELDS));
  for (const f of fields) if (!chance(0.15)) msg[f] = value(c);
  // The action envelope: whole and fresh most of the time, so the fuzz reaches each handler's own field checks.
  const stamp = c.state.actionStamp ?? { turn: g(c).turn, baseSeq: g(c).seq, connection: "watcher" };
  const envelope = { cid: `fz-${messagesSent}`, turn: stamp.turn, baseSeq: stamp.baseSeq, connection: stamp.connection };
  // 60% whole, 30% with exactly one part wrong or missing (the sharpest test of each part's check), 10% each part at random.
  const mode = rand();
  const odd = pick(Object.keys(envelope));
  for (const [k, v] of Object.entries(envelope)) {
    const keep = mode < 0.6 || (mode < 0.9 ? k !== odd : chance(0.5));
    if (keep) msg[k] = v;
    else if (!chance(0.2)) msg[k] = k === "baseSeq" || k === "turn" ? pick([v - 1, v + 1, -1, 0.5, "1", null, 1e308]) : value(c);
  }
  if (chance(0.03)) msg[pick(["wayfarerMode", "numberTokens"])] = value(c);
  if (SEAT_ONLY.has(type) && chance(0.5)) delete msg.cid;
  // Kept under the host's maxPayload, so every socket should stay open (check 3).
  if (JSON.stringify(msg).length > 15 * 1024) return fuzz(c, type);
  return msg;
}

// --- The proof's own reading of what is legal ---------------------------------------------------------------------------
// Types that pass through freshAction (server/host.mjs handle(), after the lobby and chat branches).
const BEFORE_FRESH = new Set(["healthPing", "tableProfileCard", "leave", "setWayfarerMode", "chat", "react", "sound", "need", "setVictoryTarget", "setNumberTokens", "ready", "wantAgain", "rename", "addBot", "removeBot", "start", "again", ...PROFILE_TYPES, ...TTT_TYPES]);
const PARALLEL = new Set(["discard", "tradeAnswer", "tradeCounter", "tradeCounterCancel", "turnExtensionAsk", "turnExtensionAnswer"]);
// Whether `msg` gets past freshAction for seat `c`, as host.mjs documents it; a fresh cid is then spent.
function fresh(c, msg) {
  if (BEFORE_FRESH.has(msg.type) || msg.wayfarerMode !== undefined || msg.numberTokens !== undefined) return false;
  const stamp = c.state.actionStamp;
  const parallel = pidOf(c) !== g(c).current && PARALLEL.has(msg.type);
  const ok = typeof msg.cid === "string" && msg.cid.length > 0 && msg.cid.length <= 64 &&
    Number.isSafeInteger(msg.turn) && msg.turn === stamp.turn &&
    Number.isSafeInteger(msg.baseSeq) && msg.baseSeq >= 0 && msg.baseSeq <= stamp.baseSeq && (parallel || msg.baseSeq === stamp.baseSeq) &&
    msg.connection === stamp.connection && !c.ledger.includes(msg.cid);
  if (ok) {
    c.ledger.push(msg.cid);
    if (c.ledger.length > 32) c.ledger.shift();
  }
  return ok;
}
const isRes = (r) => typeof r === "string" && RESOURCES.includes(r);
const plain = (o) => o !== null && typeof o === "object" && !Array.isArray(o);
const bag = (o) => plain(o) && Object.entries(o).every(([k, n]) => isRes(k) && Number.isSafeInteger(n) && n >= 0);
const opt = (v, test) => v === undefined || v === null || test(v);
// May this message move the game at all? Only a fresh, well-formed intent the host's legal lists allow.
function mayMove(c, msg, wasFresh) {
  if (!wasFresh) return false;
  const game = g(c);
  const l = c.state.legal;
  const pid = (v) => typeof v === "string" && game.players.some((p) => p.id === v);
  const hex = (v) => typeof v === "string" && game.hexes.some((h) => h.id === v);
  switch (msg.type) {
    case "roll": return l.actions.includes("roll");
    case "pass": return l.actions.includes("pass");
    case "buy": return l.actions.includes("buy");
    case "place":
      return ["outpost", "path", "stronghold"].includes(msg.kind) && typeof msg.id === "string" && l[msg.kind].includes(msg.id);
    case "rob": return typeof msg.hexId === "string" && l.wayfarer.includes(msg.hexId) && opt(msg.stealFrom, pid);
    case "play":
      if (typeof msg.card !== "string" || !l.actions.includes(`play:${msg.card}`)) return false;
      if (msg.card === "knight") return hex(msg.hexId) && opt(msg.stealFrom, pid);
      if (msg.card === "road") return opt(msg.ids, (v) => Array.isArray(v) && v.length <= 2 && v.every((e) => typeof e === "string" && game.edges.some((x) => x.id === e)));
      if (msg.card === "plenty") return opt(msg.resources, (v) => Array.isArray(v) && v.length <= 2 && v.every(isRes));
      return isRes(msg.resource);
    case "discard": return l.discard > 0 && bag(msg.cards ?? msg.resources ?? {});
    case "tradeBank":
      return game.phase === "main" && isRes(msg.give) && isRes(msg.take ?? msg.want) && (msg.count === undefined || (Number.isSafeInteger(msg.count) && msg.count > 0));
    default: return false;
  }
}
const hands = (game) => JSON.stringify(game.players.map((p) => [p.id, p.resources ?? null, p.goods ?? null, p.hidden ?? null, p.fortunes ?? null]));

// A barrier: a frame whose answer only that handler gives, so everything before it on this socket has been handled.
const BARRIER = {
  rename: { msg: { type: "rename", name: "Barrier" }, texts: ["Names are fixed once the game starts."] },
  target: { msg: { type: "setVictoryTarget", value: 7 }, texts: ["The target is fixed for this game.", "Only the host can choose the target."] },
};
async function barrier(c, type) {
  const b = type === "rename" ? BARRIER.target : BARRIER.rename;
  const count = () => c.inbox.filter((m) => m.type === "error" && b.texts.includes(m.message)).length;
  const n = count();
  c.raw(b.msg);
  await until(() => count() > n || c.closed, `${c.name} barrier after ${type}`);
}

// Check 2 for a window: no state on `c` since inbox index `from` moved the game or a hand.
function unmoved(c, from, before, why) {
  for (const m of c.inbox.slice(from)) {
    if (m.type !== "state") continue;
    if (m.game.seq !== before.seq || hands(m.game) !== before.hands) {
      fail(`check 2: ${why} moved the game on ${c.name}`, { seq: [before.seq, m.game.seq], phase: m.game.phase });
    }
  }
}
const snap = (c) => ({ seq: g(c).seq, hands: hands(g(c)) });

// Check 1 and check 3.
let probes = 0;
async function healthy(after) {
  if (host.exitCode !== null || host.signalCode !== null) fail(`check 1: the host exited after ${after}`, { code: host.exitCode, signal: host.signalCode });
  if (/message failed|unhandled|TypeError|RangeError/i.test(stderr)) fail(`check 1: a handler failed after ${after}`);
  const probe = client(`probe${probes++}`);
  await probe.opened;
  probe.raw({ type: "hello", code: "ZZZZ", name: "Probe", proto: PROTO, caps: CAPS });
  await until(() => probe.inbox.length > 0, `check 1: a fresh hello after ${after}`);
  probe.ws.close();
  sockets.splice(sockets.indexOf(probe), 1);
  for (const c of sockets) if (c.closed && c.closed.code !== 1009) fail(`check 3: ${c.name} was closed after ${after}`, c.closed);
}

// --- The tables --------------------------------------------------------------------------------------------------------
const classic = await table("C", {}, 1, 1);
classic.watcher = await seated("CW", { code: classic.code, watch: true });
await until(() => classic.watcher.state, "classic watcher state");
const expanded = await table("X", { variant: "expanded" }, 0, 5);
const fog = await table("F", { fog: "on" }, 0, 2);
for (const t of [classic, expanded, fog]) await setup(t);
console.log(`tables: classic ${classic.code} (2 seats, a bot, a watcher), expanded ${expanded.code} (${g(expanded.seats[0]).players.length} seats), fog ${fog.code} (${g(fog.seats[0]).players.length} seats), all past setup`);

let offTurn = 0, onTurnSent = 0, moved = 0, candidates = 0;
for (const type of TYPES) {
  // From the seat not on turn, and from the watcher, at the classic table: nothing may move.
  const mover = await settle(classic, type);
  if (mover) {
    const idle = classic.seats.find((c) => c !== mover);
    const all = [...classic.seats, classic.watcher];
    // settle() returns once the seat on turn is up to date; another client may still be owed that state, and would look moved.
    await until(() => all.every((c) => g(c).seq === g(mover).seq), () => `classic clients level before ${type} ${JSON.stringify(all.map((c) => [c.name, g(c).seq]))}`);
    const marks = all.map((c) => [c, c.inbox.length, snap(c)]);
    for (let i = 0; i < PER_BATCH; i++) {
      const msg = fuzz(idle, type);
      fresh(idle, msg); // keeps the proof's copy of the seat's cid ledger in step with the host's
      idle.raw(msg);
      classic.watcher.raw(fuzz(classic.watcher, type));
    }
    offTurn += 2 * PER_BATCH;
    await barrier(idle, type);
    await barrier(mover, type);
    for (const [c, from, before] of marks) unmoved(c, from, before, `${type} from the seat not on turn`);
  }
  // From the seat on turn, one message at a time, at every table.
  for (const t of [classic, expanded, fog]) {
    for (let i = 0; i < PER_BATCH; i++) {
      let c = await settle(t, type);
      if (!c) break;
      // For the first PREP messages of a batch, a legal roll or pass first puts the seat in the phase where this type can
      // be legal, so a skipped field check has a live action to let through. Capped, so the games run on but do not end.
      if (i < (type === "roll" || type === "pass" ? TURN_PREP[t.label] : PREP) && (type === "roll" ? c.state.legal.actions.includes("pass") : ACTION_TYPES.includes(type) && c.state.legal.actions.includes("roll"))) {
        const seq = g(c).seq;
        c.send({ type: type === "roll" ? "pass" : "roll" });
        await until(() => g(c).seq > seq, `${t.label} prep for ${type}`);
        c = await settle(t, type);
        if (!c) break;
      }
      const msg = fuzz(c, type);
      const before = snap(c);
      const wasFresh = fresh(c, msg);
      const legal = mayMove(c, msg, wasFresh);
      if (legal) candidates++;
      const from = c.inbox.length;
      c.raw(msg);
      onTurnSent++;
      await barrier(c, type);
      const window = c.inbox.slice(from);
      const traded = window.some((m) => m.type === "tradeClosed" && m.taker);
      // The win goes out only once it is on disk (#889), so a legal move that ends the game shows in a later window.
      const won = t.pending && window.some((m) => m.type === "state" && m.game.phase === "over");
      const changed = window.some((m) => m.type === "state" && (m.game.seq !== before.seq || hands(m.game) !== before.hands));
      if (changed) {
        if (!legal && !traded && !won) unmoved(c, from, before, `${type} ${JSON.stringify(msg).slice(0, 300)} from the seat on turn`);
        moved++;
      }
      t.pending = legal && !changed;
    }
  }
  await healthy(type);
}

// Every batch ran whole. A table whose game ended makes settle() return nothing, and its batches are then skipped
// without a word: the totals would shrink while every check above still passed.
const wantOff = TYPES.length * 2 * PER_BATCH;
const wantOn = TYPES.length * 3 * PER_BATCH;
if (offTurn !== wantOff || onTurnSent !== wantOn) fail(`a batch was cut short: ${offTurn} of ${wantOff} sent off turn, ${onTurnSent} of ${wantOn} on turn`, [classic, expanded, fog].map((t) => `${t.label} ${g(t.seats[0]).phase}`));

// Check 4: once the last writes land, every room file parses.
for (const t of [classic, expanded, fog]) await settle(t);
await new Promise((r) => setTimeout(r, 300));
const files = readdirSync(ROOMS_DIR).filter((f) => f.endsWith(".json"));
for (const f of files) {
  try { JSON.parse(readFileSync(path.join(ROOMS_DIR, f), "utf8")); } catch (err) { fail(`check 4: ${f} does not parse`, String(err)); }
}
for (const t of [classic, expanded, fog]) if (!files.includes(`${t.code}.json`)) fail(`check 4: no room file for ${t.code}`);
await healthy("the run");
const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.log(`${TYPES.length} types: ${offTurn} from the seat not on turn and the watcher, ${onTurnSent} from the seat on turn (${candidates} were legal intents; ${moved} moved the game, each a legal action or a taken trade)`);
console.log(`games: ${[classic, expanded, fog].map((t) => `${t.label} ${g(t.seats[0]).phase} turn ${g(t.seats[0]).turn} seq ${g(t.seats[0]).seq}`).join(", ")}`);
console.log(`room files: ${files.length} parse; every socket still open; host alive`);
console.log(`proto-fuzz-prove: ok, ${messagesSent} messages sent in ${seconds} s (seed ${SEED})`);
for (const c of sockets) c.ws.terminate();
host.kill("SIGTERM");
process.exit(0);
