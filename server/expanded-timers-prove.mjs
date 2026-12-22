// #1612: turn timers follow the real actor (docs/design/six-players.md, "Lobby and network limits", last paragraph; "Save,
// restart, and rejoin compatibility"). One real host with TURN_MS=3000 and TURN_TOTAL_MS=4500, killed -9 and restarted
// on the same room folder, its dice queued from a file. Five and six real sockets per expanded room, and a classic room
// beside them for comparison:
// 1. The window is on the partner during a partner activation and on the primary otherwise; the primary's window and
//    budget are cleared the moment the partner starts, and the partner gets a full window of its own.
// 2. A partner timeout in the action phase passes to the next primary; a primary timeout rolls, then passes, as classic.
// 3. A seven: every seat that owes a discard is waited on with its own window; one discarding never moves another's
//    deadline; the actor gets no build choices meanwhile; a timeout halves the hand as classic.
// 4. A reconnect mid partner activation keeps the remaining time and the budget; a kill -9 restart mid partner activation
//    and mid discard keeps every remaining deadline.
// 5. Each activation is its own turn: an extension granted on a seat's partner activation is not in force on its primary
//    activation in the same round, even with no state push between them; a seat's budget restarts even when bots played
//    every activation in between; and a bot that was a partner earlier in the round still asks the table on its own turn.
// 6. The classic three-seat room times out, rolls, passes, reconnects and keys its extensions exactly as before.
// 7. Classic three and four seats, one person with bots (#1661): every new turn of the person gets a full window and
//    budget though the bots play every turn in between in one go, also after a discard owed in a bot's turn and after
//    answering a bot's ask. These two rooms run beside 6 and the five-seat cases.
// 8. Setup with one person and bots (#1671): each setup step of the person (an outpost, then its path) gets a full window
//    and budget, though setup stays in round 0: after its own roll-off roll, after bots placed in between (classic three
//    seats, and five seats), and on the last seat's two steps back to back (four seats). The path shares its outpost's
//    budget, also across a reconnect. These rooms run beside 7.
// 9. A roll-off tie with one person and bots (#1681): the person's re-roll after a slow roll and a tie gets a full window
//    and budget, also when the same seats tie twice; a reconnect within one roll keeps the deadline. Classic three seats
//    and five seats, beside 7.
// 10. Within one roll-off roll, two people and a bot (#1691): a chat line, the other person's drop and rejoin, a failed timer
//    vote and the roller's own chat line leave the roller's deadline and budget exactly; its own rejoin keeps the budget.
//    Beside 7, rolling no dice.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame, pairedTradeAsk } from "../src/lib/game/expanded.ts";
import { applyAction, totalVP } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";

const SERVER = fileURLToPath(new URL(".", import.meta.url));
const TURN = 3000;
const TOTAL = 4500;
const EXTRA = 3000;
const TOL = 500;
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-xtimers-"));
const DICE = path.join(dir, "dice.txt");
const sockets = [];
let host = null;
process.on("exit", () => {
  host?.proc.kill("SIGKILL");
  for (const c of sockets) c.ws.terminate();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0;
const ok = (cond, msg, detail) => {
  assert.ok(cond, detail === undefined ? msg : `${msg}: ${JSON.stringify(detail)}`);
  checks++;
};
const eq = (a, b, msg) => {
  assert.deepEqual(a, b, msg);
  checks++;
};
const near = (got, want, msg, tol = TOL) => ok(Math.abs(got - want) <= tol, `${msg} (got ${got}, want ${want} +/- ${tol})`);

// The host's dice: each die is the next queued face, else a 3 (a 6 rolled, never a seven).
writeFileSync(DICE, "");
writeFileSync(
  path.join(dir, "dice.mjs"),
  `import { readFileSync } from "node:fs";\nlet n = 0;\ncrypto.getRandomValues = (buf) => {\n  const faces = readFileSync(${JSON.stringify(DICE)}, "utf8").split(",").filter(Boolean).map(Number);\n  for (let i = 0; i < buf.length; i++) buf[i] = (n < faces.length ? faces[n++] : 3) - 1;\n  return buf;\n};\n`,
);
const queueDice = (...faces) => appendFileSync(DICE, `${faces.join(",")},`);

// The local rules roll through crypto.getRandomValues too: a fixed xorshift, so the built games are the same every run.
let xs = 1612;
crypto.getRandomValues = (buf) => {
  for (let i = 0; i < buf.length; i++) {
    xs ^= xs << 13; xs >>>= 0; xs ^= xs >>> 17; xs ^= xs << 5; xs >>>= 0;
    buf[i] = xs;
  }
  return buf;
};

function boot() {
  const proc = spawn(process.execPath, ["--import", path.join(dir, "dice.mjs"), "--import", "./register.mjs", "host.mjs"], {
    cwd: SERVER,
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, PROFILES_DIR: `${dir}/profiles`, SAVE_MS: "20", ACT_CAP: "1000", ACT_RATE: "1000", GRACE_MS: "600000", HOLD_MS: "600000", TURN_MS: String(TURN), TURN_TOTAL_MS: String(TOTAL), TURN_EXTENSION_MS: String(EXTRA), TURN_VOTE_MS: "5000", BOT_ANSWER_MS: "60000", PEOPLE_FIRST_MS: "60000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const h = { proc, out: "", err: "" };
  proc.stdout.on("data", (d) => (h.out += d));
  proc.stderr.on("data", (d) => (h.err += d));
  return new Promise((resolve, reject) => {
    proc.stdout.on("data", () => {
      const m = h.out.match(/listening (\d+)/);
      if (m && !h.port) resolve(Object.assign(h, { port: Number(m[1]) }));
    });
    proc.on("exit", (c) => reject(new Error(`host exited ${c}: ${h.err}`)));
  });
}

async function kill9() {
  const h = host;
  h.proc.removeAllListeners("exit");
  h.proc.kill("SIGKILL");
  await new Promise((r) => (h.proc.exitCode !== null || h.proc.signalCode ? r() : h.proc.once("exit", r)));
  for (const c of sockets) c.ws.terminate();
  host = null;
}

async function client(code, pid) {
  const ws = new WebSocket(`ws://127.0.0.1:${host.port}`);
  const c = { ws, pid, inbox: [], waiters: [], state: null, logs: [], states: [] };
  sockets.push(c);
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === "state") {
      c.state = msg;
      c.states.push(msg);
    }
    if (msg.type === "log") c.logs.push(msg.text);
    c.inbox.push(msg);
  });
  c.send = (msg) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: crypto.randomUUID(), ...msg }));
  c.until = async (cond, what, ms = 5000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = cond();
      if (v) return v;
      if (Date.now() > end) throw new Error(`${code} ${pid} waited for ${what}; last state ${JSON.stringify(c.state && { seq: c.state.game.seq, phase: c.state.game.phase, current: c.state.game.current, role: c.state.game.role, turnPlayer: c.state.turnPlayer })}; logs ${JSON.stringify(c.logs.slice(-4))}`);
      await sleep(10);
    }
  };
  await new Promise((res, rej) => {
    ws.once("open", res);
    ws.once("error", rej);
  });
  ws.send(JSON.stringify({ type: "hello", caps: ["expanded"], code, secret: `${code}-${pid}` }));
  await c.until(() => c.inbox.find((m) => m.type === "welcome"), "welcome");
  await c.until(() => c.state, "state");
  return c;
}

async function seatAll(code, pids) {
  const cs = {};
  for (const pid of pids) cs[pid] = await client(code, pid);
  return cs;
}

const roomFile = (code) => JSON.parse(readFileSync(path.join(dir, `${code}.json`), "utf8"));
const seatFile = (code, pid) => roomFile(code).seats.find((s) => s.pid === pid);
// The room file once the host has saved the game at `seq` or later and `pred` holds of it.
async function saved(code, pred = () => true, what = "saved room") {
  const end = Date.now() + 5000;
  for (;;) {
    try {
      const r = roomFile(code);
      if (pred(r)) return r;
    } catch {}
    if (Date.now() > end) throw new Error(`${code} never saved: ${what}`);
    await sleep(15);
  }
}
const left = (s) => s.turnDeadline - s.serverNow;
// A fresh full window for `pid`, as the host armed it: in the state it sent, no more than TURN left and not much less
// (both times are the host's, but a later push may carry the same deadline); in the saved room, exactly TURN from the
// start of the seat's budget, a start no earlier than `after`. A budget carried over from an earlier activation starts
// before `after` and ends TOTAL after its start.
async function fresh(code, pid, s, msg, after = 0) {
  ok(left(s) <= TURN && left(s) >= TURN - 1500, `${msg}: ${left(s)} ms left as the host sent it`);
  const r = await saved(code, (x) => x.game.seq >= s.game.seq && x.seats.find((y) => y.pid === pid).turnDeadline, `${msg}: the saved window`);
  const seat = r.seats.find((y) => y.pid === pid);
  eq(seat.turnDeadline - seat.turnStartedAt, TURN, `${msg}: the host armed a full window at the start of the seat's budget`);
  ok(seat.turnStartedAt >= after, `${msg}: the budget started with this activation`, { startedAt: seat.turnStartedAt, after });
  return seat;
}
const newest = (cs) => Object.values(cs).reduce((a, c) => (!a || c.state.game.seq > a.state.game.seq ? c : a), null).state;
// Every socket at `seq` or later, and the state they share.
async function settled(cs, pred, what) {
  for (const c of Object.values(cs)) await c.until(() => pred(c.state), what, TOTAL + 3000);
  return newest(cs);
}

function act(g, pid, action) {
  const r = applyAction(g, pid, action);
  assert.equal(r.error, undefined, `${pid} ${action.type}: ${r.error}`);
  return r.state;
}
function setupBy(g) {
  for (let i = 0; g.phase === "rollOff" || g.phase.startsWith("setup"); i++) {
    assert(i < 200, "setup ends");
    g = act(g, g.current, chooseBotAction(g, g.current));
  }
  return g;
}
const empty = () => ({ timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 });
// Hands as given, the bank holding the rest of `bank` per good (0 for a bank that pays nobody).
function hands(g, given, bank) {
  for (const p of g.players) p.resources = { ...empty(), ...(given[p.id] ?? {}) };
  for (const r of RESOURCES) g.bank[r] = bank === 0 ? 0 : bank - g.players.reduce((n, p) => n + p.resources[r], 0);
}
function writeRoom(code, g, bots = []) {
  const seats = [...g.players].sort((x, y) => x.id.localeCompare(y.id)).map((p, i) => ({ id: `s${i}`, name: p.name.replace(/ \(bot\)$/, ""), color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}`, ...(bots.includes(p.id) ? { bot: true } : {}), turnDeadline: null, turnStartedAt: null }));
  for (const p of g.players) if (bots.includes(p.id)) Object.assign(p, { kind: "bot", name: `${p.name} (bot)` });
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, visibility: "private", host: "s0", next: seats.length, botDeclined: {}, recoveryPids: [], chat: [], chatSeq: 0, game: g, victoryTarget: 10, wayfarerMode: "on", ...(g.variant ? { variant: "expanded" } : {}), seats, roster: null, outcome: null, assisted: [], shape: 3, savedAt: Date.now() }));
}
const NAMES = ["Ember", "Tide", "Dune", "Pine", "Moss", "Flint"];
const expanded = (n, seed) => setupBy(createExpandedGame({ humans: NAMES.slice(0, n).map((name) => ({ name })), bots: 0, seed }));
// The game at `players[i]`'s primary action phase, rolled locally with a 6.
function primaryMain(g) {
  g = structuredClone(g);
  Object.assign(g, { phase: "main", dice: [3, 3] });
  return g;
}
const at = (g, i) => g.players[(i + g.players.length * 2) % g.players.length].id;
const total = (bag) => RESOURCES.reduce((n, x) => n + bag[x], 0);
function discardOf(hand, n) {
  const out = {};
  for (const r of RESOURCES) {
    const k = Math.min(n, hand[r]);
    if (k) out[r] = k;
    n -= k;
  }
  return out;
}
const nameOf = (g, pid) => g.players.find((p) => p.id === pid).name.replace(/ \(bot\)$/, "");
const tooLong = (g, pid) => `${nameOf(g, pid)} took too long; the table moved on.`;

// ---- Rooms, built before the host starts. ----
// XSIX: six people, players[0] primary in its action phase. players[3] (its partner) can trade with the bank; players 1,
// 2 and 5 hold hands over seven for the seven later on.
const six = primaryMain(expanded(6, 1612));
hands(six, { [at(six, 3)]: { timber: 4 }, [at(six, 1)]: { grain: 5, ore: 5 }, [at(six, 2)]: { wool: 5, timber: 4 }, [at(six, 5)]: { clay: 4, grain: 5 } }, 24);
writeRoom("XSIX", six);
// XFIV: five people, players[0] primary in its action phase.
const five = primaryMain(expanded(5, 1613));
hands(five, {}, 24);
writeRoom("XFIV", five);
// XBOT: one person, players[3], on its partner activation; four bots with nothing and a bank that pays nobody, so the bots
// roll and pass straight through two paired turns until the person is the primary.
const lone = primaryMain(expanded(5, 1614));
Object.assign(lone, { role: "partner", current: at(lone, 3), activation: lone.activation + 1 });
hands(lone, {}, 0);
writeRoom("XBOT", lone, [0, 1, 2, 4].map((i) => at(lone, i)));
// XEXT: six seats, people at players[0] and players[3], bots elsewhere with nothing and a bank that pays nobody.
// players[3] is on its partner activation (players[0] primary); the bots then play players 1 and 2's paired turns in one
// go, so no state push sees another seat act before players[3] is the primary, in the same round.
const ext = primaryMain(expanded(6, 1616));
Object.assign(ext, { role: "partner", current: at(ext, 3), activation: ext.activation + 1 });
hands(ext, {}, 0);
writeRoom("XEXT", ext, [1, 2, 4, 5].map((i) => at(ext, i)));
// XASK: players[3] is a bot, partner of players[0]; everyone else is a person. As a partner the bot only passes; as the
// primary later in the same round it is one card short of a stronghold and asks the table.
const asks = primaryMain(expanded(5, 1615));
const asker = at(asks, 3);
hands(asks, { [asker]: { timber: 1, grain: 2, ore: 2 } }, 0);
writeRoom("XASK", asks, [asker]);
{
  const partner = { ...structuredClone(asks), role: "partner", current: asker };
  const primary = { ...structuredClone(asks), role: "primary", current: asker, primary: asker };
  eq(chooseBotAction(partner, asker), { type: "endTurn" }, "XASK: as a partner the bot passes");
  ok(pairedTradeAsk(primary, asker, undefined), "XASK: as the primary the bot asks the table");
}
// CTRI: a classic three-seat room, players[0] in its action phase, holding 4 timber for a bank trade.
let tri = createGame({ humans: NAMES.slice(0, 3).map((name) => ({ name })), bots: 0, seed: 1612 });
tri = primaryMain(setupBy(tri));
hands(tri, { [at(tri, 0)]: { timber: 4 } }, 19);
writeRoom("CTRI", tri);
// CB3: classic three seats, one person (players[0], in its action phase, holding 8 cards so a seven makes it discard) and
// two bots with nothing, the bank paying nobody: the bots roll and pass straight through to the person's next turn.
const cb3 = primaryMain(setupBy(createGame({ humans: NAMES.slice(0, 3).map((name) => ({ name })), bots: 0, seed: 1661 })));
hands(cb3, { [at(cb3, 0)]: { grain: 4, ore: 4 } }, 0);
writeRoom("CB3", cb3, [1, 2].map((i) => at(cb3, i)));
// CB4: classic four seats, one person (players[0], in its action phase, holding grain) and three bots. players[1] is one
// grain short of a stronghold, so on its turn it asks the table, and the person answers between two of its own turns.
const cb4 = primaryMain(setupBy(createGame({ humans: NAMES.slice(0, 4).map((name) => ({ name })), bots: 0, seed: 1661 })));
const cbAsker = at(cb4, 1);
hands(cb4, { [at(cb4, 0)]: { grain: 2 }, [cbAsker]: { timber: 1, grain: 2, ore: 2 } }, 0);
writeRoom("CB4", cb4, [1, 2, 3].map((i) => at(cb4, i)));
ok(pairedTradeAsk({ ...structuredClone(cb4), current: cbAsker }, cbAsker, undefined), "CB4: on its turn the bot asks the table");
// CS3: classic three seats in the roll-off, one person (players[0]) and two bots that rolled a 1 and a 2. The person's roll
// (an unqueued die is a 3) wins, so it places first, then the bots place four steps in between, then the person again.
const cs3 = createGame({ humans: NAMES.slice(0, 3).map((name) => ({ name })), bots: 0, seed: 1671 });
Object.assign(cs3, { current: at(cs3, 0), rollOff: { rolls: { [at(cs3, 1)]: 1, [at(cs3, 2)]: 2 }, pending: [at(cs3, 0)] } });
writeRoom("CS3", cs3, [1, 2].map((i) => at(cs3, i)));
// Played locally up to `setupIndex` `i`, its outpost next.
function setupTo(g, i) {
  for (let k = 0; g.phase === "rollOff" || !(g.phase === "setupSettle" && g.setupIndex === i); k++) {
    assert(k < 200, `setup reaches step ${i}`);
    g = act(g, g.current, chooseBotAction(g, g.current));
  }
  return g;
}
// CS4: classic four seats, one person at the last seat (players[3]), whose two setup steps come back to back; the bots
// placed the first three.
const cs4 = setupTo(createGame({ humans: NAMES.slice(0, 4).map((name) => ({ name })), bots: 0, seed: 1671 }), 3);
eq(cs4.current, at(cs4, 3), "CS4: the last seat places step 3");
writeRoom("CS4", cs4, [0, 1, 2].map((i) => at(cs4, i)));
// XS5: five seats, one person placing first (players[0]) and four bots placing eight steps in between.
const xs5 = setupTo(createExpandedGame({ humans: NAMES.slice(0, 5).map((name) => ({ name })), bots: 0, seed: 1671 }), 0);
eq([xs5.current, xs5.role ?? null], [at(xs5, 0), null], "XS5: the first seat places, with no paired turn in setup");
writeRoom("XS5", xs5, [1, 2, 3, 4].map((i) => at(xs5, i)));
// CRO: classic three seats in the roll-off, one person (players[0]) to roll last, the bots on a 3 and a 1. An unqueued die
// is a 3, so the person ties the first bot, and both roll again with the person first; every re-roll ties again the same
// way, so the saved roll-off is the same from the second round on. XRO: the same on five seats, before any paired turn.
function tiedRollOff(g, code) {
  const [H, ...bots] = g.players.map((p) => p.id);
  Object.assign(g, { current: H, rollOff: { rolls: Object.fromEntries(bots.map((b, i) => [b, i ? 1 : 3])), pending: [H] } });
  writeRoom(code, g, bots);
  return g;
}
const cro = tiedRollOff(createGame({ humans: NAMES.slice(0, 3).map((name) => ({ name })), bots: 0, seed: 1681 }), "CRO");
const xro = tiedRollOff(createExpandedGame({ humans: NAMES.slice(0, 5).map((name) => ({ name })), bots: 0, seed: 1681 }), "XRO");
// CRQ: classic three seats in the roll-off, two people and a bot. players[1] (a person) and the bot have rolled; players[0]
// (a person) is the only seat left to roll.
const crq = createGame({ humans: NAMES.slice(0, 3).map((name) => ({ name })), bots: 0, seed: 1691 });
Object.assign(crq, { current: at(crq, 0), rollOff: { rolls: { [at(crq, 1)]: 1, [at(crq, 2)]: 2 }, pending: [at(crq, 0)] } });
writeRoom("CRQ", crq, [at(crq, 2)]);

// ---- 7. Classic, one person and bots (#1661). ----
// The rule: a seat gets a TURN_MS inactivity window inside a total waited-on budget, the same for rolling, discarding and
// the action phase, and an action renews the window but never the budget (docs/design/turn-timer-presets.md, "Current
// behavior"); only a turn that moves on clears the budget (host.mjs, armTurns). So every new turn of the person starts
// with a full window and a full budget, though the bots play every turn in between in one go and no state push sees the
// person unwaited. A discard owed in a bot's turn is in another turn, so it gets a full window of its own, and neither it
// nor answering a bot's ask carries into the person's next turn.
// CB3 and CB4 run beside the classic and the five-seat cases, on the same host, and are done before the six-seat case
// queues its seven and kills the host. The dice are shared, so CB3 rolls its seven first: CB4 and the five-seat cases
// and CTRI start after it. The bot's roll is checked to be the queued seven.
const budget = async (code, pid) => (await saved(code, (r) => r.seats.find((x) => x.pid === pid).turnDeadline, `${code}: ${pid}'s window`)).seats.find((x) => x.pid === pid);
const until = (t) => sleep(Math.max(0, t - Date.now()));
const next = (c, seq, phase, what) => c.until(() => c.state.game.seq > seq && c.state.game.phase === phase && c.state, what, TOTAL + 3000);
const nextRoll = (c, seq, what) => c.until(() => c.state.game.seq > seq && c.state.game.phase === "roll" && c.state.game.current === c.pid && c.state, what, TOTAL + 3000);

// ---- A rematch, one person and bots (#1672). ----
// The new game's turns are numbered from round 0 again, so a turn key saved in the last game must not carry its window or
// budget into the new one (replay forgets every seat's key). The person's first wait in the new game, its roll-off roll,
// gets a full window and budget, though its last turn in the finished game used 0.8 of a window. The finished game's
// push already leaves the person no window and no budget, checked here too, so replay's reset is a second guard.
// CRM: classic three seats, the person (players[0], the table's host) in its action phase and two bots. players[1] already
// holds the points to win, so it wins as its turn starts when the person passes; the finished game rolls no die.
const crm = primaryMain(setupBy(createGame({ humans: NAMES.slice(0, 3).map((name) => ({ name })), bots: 0, seed: 1672 })));
hands(crm, {}, 0);
crm.players[1].hidden.vp = 10 - totalVP(crm, at(crm, 1));
writeRoom("CRM", crm, [1, 2].map((i) => at(crm, i)));
{
  const r = roomFile("CRM");
  r.host = r.seats.find((s) => s.pid === at(crm, 0)).id;
  writeFileSync(path.join(dir, "CRM.json"), JSON.stringify(r));
}
// Starts after CB3's seven and is done before the six-seat case queues its own: a bot's roll-off roll in the new game takes
// an unqueued die.
async function classicRematch() {
  const g = crm;
  const [H, W] = [at(g, 0), at(g, 1)];
  const c = await client("CRM", H);
  const start = (await budget("CRM", H)).turnStartedAt;
  await until(start + 0.8 * TURN);
  c.send({ type: "pass" });
  let s = await c.until(() => c.state.game.phase === "over" && c.state, "rematch: the bot wins as its turn starts");
  eq(s.game.winner, W, "rematch: the bot after the person won");
  const over = (await saved("CRM", (r) => r.game.phase === "over", "rematch: the finished game saved")).seats.find((x) => x.pid === H);
  eq([over.turnDeadline, over.turnStartedAt], [null, null], "rematch: the finished game leaves the person no window and no budget");
  const did = Date.now();
  c.send({ type: "again" });
  s = await c.until(() => c.state.game.phase === "rollOff" && c.state.game.current === c.state.you && c.state, "rematch: the person's roll-off roll in the new game", TOTAL + 3000);
  const P = s.you;
  eq([s.game.turn, s.turnPlayer], [0, P], "rematch: the new game is in round 0 and the person's window runs");
  await fresh("CRM", P, s, "rematch: the person's first wait in the new game gets a full window and budget", did);
  c.ws.terminate();
  await saved("CRM", (r) => r.seats.find((x) => x.pid === P).turnDeadline === null, "rematch: the dropped seat is disarmed");
  console.log(`rematch: CRM, one person with two bots, its roll-off roll after a rematch a full ${TURN} ms window (${left(s)} ms), its last turn in the finished game ${Math.round(0.8 * TURN)} ms in`);
}
async function classicBots3(rolled) {
  const lines = [];
  const g = cb3;
  const H = at(g, 0);
  const c = await client("CB3", H);
  // Turn 1: the person passes 0.8 of its window in; the first bot rolls a seven and the person owes a discard in that
  // bot's turn.
  let start = (await budget("CB3", H)).turnStartedAt;
  await until(start + 0.8 * TURN);
  queueDice(3, 4);
  let did = Date.now();
  c.send({ type: "pass" });
  let s = await next(c, g.seq, "discard", "classic bots: a bot's seven");
  rolled();
  eq(s.game.dice, [3, 4], "classic bots: the bot rolled the queued seven");
  eq([s.game.current, Object.keys(s.game.discardNeeded), s.turnPlayer], [at(g, 1), [H], H], "classic bots: in the bot's turn only the person owes a discard, and its window runs");
  await fresh("CB3", H, s, "classic bots, three seats: a discard owed in a bot's turn gets a full window of its own", did);
  lines.push(`CB3 discard in a bot's turn: ${left(s)} ms`);
  start = (await budget("CB3", H)).turnStartedAt;
  await until(start + 0.8 * TURN);
  did = Date.now();
  c.send({ type: "discard", cards: discardOf(s.game.players.find((p) => p.id === H).resources, s.game.discardNeeded[H]) });
  s = await nextRoll(c, s.game.seq, "classic bots: the person's next turn after its discard");
  eq(s.game.turn, g.turn + 1, "classic bots: the two bots played their turns in between, and the round moved on");
  await fresh("CB3", H, s, "classic bots, three seats: after a discard in a bot's turn the person's new turn gets a full window and budget", did);
  lines.push(`CB3 turn after a discard: ${left(s)} ms`);
  // Turn 2: a late roll, then a late pass, so the turn uses nearly all of its budget.
  start = (await budget("CB3", H)).turnStartedAt;
  await until(start + 0.8 * TURN);
  c.send({ type: "roll" });
  s = await next(c, s.game.seq, "main", "classic bots: the person's late roll");
  near(s.turnDeadline, start + TOTAL, "classic bots: after a late roll the window is what the turn's budget has left");
  await until(s.turnDeadline - 300);
  did = Date.now();
  c.send({ type: "pass" });
  s = await nextRoll(c, s.game.seq, "classic bots: the person's next turn after a late roll and a late pass");
  await fresh("CB3", H, s, "classic bots, three seats: a new turn gets a full window and budget after the last used nearly all of its budget", did);
  lines.push(`CB3 turn after a ${TOTAL - 300} ms turn: ${left(s)} ms`);
  // Turn 3: a roll at once, then a pass 0.8 of a window into the turn.
  start = (await budget("CB3", H)).turnStartedAt;
  c.send({ type: "roll" });
  s = await next(c, s.game.seq, "main", "classic bots: the person rolls");
  await until(start + 0.8 * TURN);
  did = Date.now();
  c.send({ type: "pass" });
  s = await nextRoll(c, s.game.seq, "classic bots: two bot turns, then the person rolls");
  await fresh("CB3", H, s, "classic bots, three seats: a new turn gets a full window and budget after the last used 0.8 of its window", did);
  lines.push(`CB3 turn after a late pass: ${left(s)} ms`);
  c.ws.terminate();
  console.log(`classic bots: CB3, one person with two bots, every new turn and the discard a full ${TURN} ms window; ${lines.join("; ")}`);
}
async function classicBots4() {
  const lines = [];
  const g = cb4;
  const H = at(g, 0);
  const c = await client("CB4", H);
  // Turn 1: the person passes late; the first bot asks the table, and the person takes the offer.
  let start = (await budget("CB4", H)).turnStartedAt;
  await until(start + 0.8 * TURN);
  c.send({ type: "pass" });
  const offer = await c.until(() => c.inbox.find((m) => m.type === "tradeOffer" && m.from === cbAsker), "classic bots: the bot asks the table");
  const asked = (await saved("CB4", (r) => r.game.current === cbAsker && r.game.phase === "main", "classic bots: the bot's ask saved")).seats.find((x) => x.pid === H);
  lines.push(`CB4 while the person answers a bot's ask: turnDeadline ${asked.turnDeadline}, turnStartedAt ${asked.turnStartedAt}`);
  await sleep(0.5 * TURN);
  let did = Date.now();
  const seq = c.state.game.seq;
  c.send({ type: "tradeAnswer", tradeId: offer.tradeId, yes: true });
  let s = await nextRoll(c, seq, "classic bots: three bot turns after the trade, then the person rolls");
  eq(s.game.players.find((p) => p.id === H).resources.grain, 1, "classic bots: the person gave the bot its grain");
  await fresh("CB4", H, s, "classic bots, four seats: after answering a bot's ask the person's new turn gets a full window and budget", did);
  lines.push(`CB4 turn after a late pass and a trade answer: ${left(s)} ms`);
  // Turn 2: a late roll, then a late pass.
  start = (await budget("CB4", H)).turnStartedAt;
  await until(start + 0.8 * TURN);
  c.send({ type: "roll" });
  s = await next(c, s.game.seq, "main", "classic bots: the person's late roll");
  await until(s.turnDeadline - 300);
  did = Date.now();
  c.send({ type: "pass" });
  s = await nextRoll(c, s.game.seq, "classic bots: the person's next turn, four seats");
  eq(s.game.turn, g.turn + 2, "classic bots: two rounds of four turns");
  await fresh("CB4", H, s, "classic bots, four seats: a new turn gets a full window and budget after the last used nearly all of its budget", did);
  lines.push(`CB4 turn after a ${TOTAL - 300} ms turn: ${left(s)} ms`);
  c.ws.terminate();
  console.log(`classic bots: CB4, one person with three bots, every new turn a full ${TURN} ms window; ${lines.join("; ")}`);
}

// ---- 8. Setup, one person and bots (#1671). ----
// Setup stays in round 0, so a seat's turn there is its setup step: an outpost, then its path. Each step starts its own
// window and budget, as a turn does (7); the path is the same step, so an outpost renews the window, never the budget.
const placeOf = (g, pid) => {
  const a = chooseBotAction(g, pid);
  return a.type === "setupSettle" ? { type: "place", kind: "outpost", id: a.vertexId } : { type: "place", kind: "path", id: a.edgeId };
};
const setupStep = (c, seq, i, what) => c.until(() => c.state.game.seq > seq && c.state.game.phase === "setupSettle" && c.state.game.setupIndex === i && c.state.game.current === c.pid && c.state, what, TOTAL + 3000);
const seatAt = async (code, pid, s) => (await saved(code, (r) => r.game.seq >= s.game.seq && r.seats.find((x) => x.pid === pid).turnDeadline, `${code}: ${pid}'s window at ${s.game.seq}`)).seats.find((x) => x.pid === pid);
// The person's outpost 0.8 of a window into its step: the path's window is what the step's budget has left.
async function lateOutpost(code, c, s, what) {
  const start = (await seatAt(code, c.pid, s)).turnStartedAt;
  await until(start + 0.8 * TURN);
  c.send(placeOf(s.game, c.pid));
  s = await next(c, s.game.seq, "setupRoad", `${what}: the person's late outpost`);
  near(s.turnDeadline, start + TOTAL, `${what}: after a late outpost the path's window is what the step's budget has left`);
  eq((await seatAt(code, c.pid, s)).turnStartedAt, start, `${what}: the path shares its outpost's budget`);
  return [s, start];
}
async function setupFirst3() {
  const g = cs3;
  const H = at(g, 0);
  const c = await client("CS3", H);
  let s = c.state;
  const start = (await seatAt("CS3", H, s)).turnStartedAt;
  await until(start + 0.8 * TURN);
  let did = Date.now();
  c.send({ type: "roll" });
  s = await setupStep(c, s.game.seq, 0, "setup, three seats: the person's roll-off roll wins");
  eq(s.game.players[0].id, H, "setup, three seats: the person places first");
  await fresh("CS3", H, s, "setup, three seats: the first outpost after the person's late roll-off roll gets a full window and budget", did);
  const first = left(s);
  [s] = await lateOutpost("CS3", c, s, "setup, three seats");
  await until(s.turnDeadline - 300);
  did = Date.now();
  c.send(placeOf(s.game, H));
  s = await setupStep(c, s.game.seq, 5, "setup, three seats: the bots place four steps, then the person again");
  await fresh("CS3", H, s, "setup, three seats: the person's second step, after bots placed in between, gets a full window and budget", did);
  c.ws.terminate();
  console.log(`setup: CS3 first outpost after a late roll-off roll ${first} ms; second step after a ${TOTAL - 300} ms first step and four bot steps ${left(s)} ms`);
}
async function setupLast4() {
  const H = at(cs4, 3);
  let c = await client("CS4", H);
  let s = c.state;
  eq([s.game.phase, s.game.setupIndex, s.turnPlayer], ["setupSettle", 3, H], "setup, four seats: the last seat's first step");
  let start;
  [s, start] = await lateOutpost("CS4", c, s, "setup, four seats");
  // A reconnect between the outpost and its path keeps the step's budget.
  const before = s.turnDeadline;
  c.ws.terminate();
  await saved("CS4", (r) => r.seats.find((x) => x.pid === H).turnDeadline === null, "setup, four seats: the dropped seat is disarmed");
  c = await client("CS4", H);
  s = c.state;
  near(s.turnDeadline, before, "setup, four seats: a reconnect before the path keeps the step's deadline");
  eq((await seatAt("CS4", H, s)).turnStartedAt, start, "setup, four seats: a reconnect before the path keeps the step's budget");
  await until(s.turnDeadline - 300);
  const did = Date.now();
  c.send(placeOf(s.game, H));
  s = await setupStep(c, s.game.seq, 4, "setup, four seats: the last seat's second step, back to back");
  await fresh("CS4", H, s, "setup, four seats: the last seat's second step, straight after its first, gets a full window and budget", did);
  c.ws.terminate();
  console.log(`setup: CS4 last seat's second step straight after a ${TOTAL - 300} ms first step (a reconnect in it) ${left(s)} ms`);
}
async function setupExpanded5() {
  const H = at(xs5, 0);
  const c = await client("XS5", H);
  let s = c.state;
  eq([s.game.phase, s.game.setupIndex, s.turnPlayer], ["setupSettle", 0, H], "setup, five seats: the person places first");
  [s] = await lateOutpost("XS5", c, s, "setup, five seats");
  await until(s.turnDeadline - 300);
  const did = Date.now();
  c.send(placeOf(s.game, H));
  s = await setupStep(c, s.game.seq, 9, "setup, five seats: the bots place eight steps, then the person again");
  eq(s.game.role ?? null, null, "setup, five seats: no paired turn yet");
  await fresh("XS5", H, s, "setup, five seats: the person's second step, after bots placed in between, gets a full window and budget", did);
  c.ws.terminate();
  console.log(`setup: XS5 second step after a ${TOTAL - 300} ms first step and eight bot steps ${left(s)} ms`);
}

// ---- 9. A roll-off tie, one person and bots (#1681). ----
// Each roll-off roll is a turn of its own, so a re-roll after a tie gets a full window and budget, though the person rolls
// again at once and the saved roll-off is the same when the same seats tie twice. Only the seat to roll is waited on, so
// within one roll nothing else moves the game; a reconnect there keeps the deadline and the budget.
const reRoll = (c, seq, what) => c.until(() => c.state.game.seq > seq && c.state.game.phase === "rollOff" && c.state.game.current === c.pid && c.state, what, TOTAL + 3000);
async function slowRoll(code, c, s, what) {
  const start = (await seatAt(code, c.pid, s)).turnStartedAt;
  await until(start + 0.8 * TURN);
  const did = Date.now();
  c.send({ type: "roll" });
  s = await reRoll(c, s.game.seq, `${what}: the person ties and rolls again`);
  eq([s.game.rollOff.pending, s.game.rollOff.tied, s.turnPlayer], [[c.pid, s.game.players[1].id], [c.pid, s.game.players[1].id], c.pid], `${what}: the person and the first bot tied and roll again, the person first, its window running`);
  await fresh(code, c.pid, s, `${what}: the person's re-roll after a slow roll and a tie gets a full window and budget`, did);
  return s;
}
async function rollOffTie(code, g, what) {
  const H = at(g, 0);
  let c = await client(code, H);
  let s = c.state;
  eq([s.game.phase, s.turnPlayer], ["rollOff", H], `${what}: the person's roll-off roll`);
  s = await slowRoll(code, c, s, `${what}, first tie`);
  const first = left(s);
  const tied = s.game.rollOff;
  s = await slowRoll(code, c, s, `${what}, second tie`);
  eq(s.game.rollOff, tied, `${what}: the second tie leaves the same saved roll-off as the first`);
  const second = left(s);
  // A reconnect within the roll keeps its deadline and budget.
  const seat = await seatAt(code, H, s);
  c.ws.terminate();
  await saved(code, (r) => r.seats.find((x) => x.pid === H).turnDeadline === null, `${what}: the dropped seat is disarmed`);
  c = await client(code, H);
  s = c.state;
  near(s.turnDeadline, seat.turnDeadline, `${what}: a reconnect within the roll keeps its deadline`);
  eq((await seatAt(code, H, s)).turnStartedAt, seat.turnStartedAt, `${what}: a reconnect within the roll keeps its budget`);
  c.ws.terminate();
  console.log(`roll-off tie: ${code} re-roll after a slow roll and a tie ${first} ms; after a second identical tie ${second} ms; a reconnect kept the deadline`);
}

// ---- 10. Within one roll-off roll, nothing but the roll moves the timer (#1691). ----
// The key is the roll-off's `seq`, and a chat line, a reconnect or a timer vote does not move `seq`: while one person waits
// to roll, half its window used, the other person chats, drops and rejoins, and a timer vote fails; then the roller chats.
// The roller's saved budget start and deadline, and the deadline each state push carries, stay exactly as they were. The
// roller's own drop and rejoin keeps the budget start, and its window restarts capped by that budget (as CTRI), so past
// TOTAL - TURN into the roll the deadline is exactly the budget's end. Rolls no dice: both sockets close before the window
// ends, so the timer never rolls for the person.
async function rollOffQuiet() {
  const code = "CRQ";
  const [A, B] = [at(crq, 0), at(crq, 1)];
  const cs = await seatAll(code, [B, A]);
  eq([cs[A].state.game.phase, cs[A].state.turnPlayer], ["rollOff", A], "roll-off quiet: the person to roll is waited on");
  const armed = await seatAt(code, A, cs[A].state);
  const [start, deadline] = [armed.turnStartedAt, armed.turnDeadline];
  eq(deadline - start, TURN, "roll-off quiet: a full window");
  const same = async (what, t, pred = () => true) => {
    const seat = (await saved(code, (r) => r.savedAt >= t && pred(r), `roll-off quiet: saved after ${what}`)).seats.find((x) => x.pid === A);
    eq([seat.turnStartedAt, seat.turnDeadline], [start, deadline], `roll-off quiet: ${what} leaves the roller's budget start and deadline`);
  };
  const pushed = async (what, n, pred = () => true) => {
    const s = await cs[A].until(() => cs[A].states.length > n && pred(cs[A].state) && cs[A].state, `roll-off quiet: a state push after ${what}`);
    eq([s.game.seq, s.turnPlayer, s.turnDeadline], [crq.seq, A, deadline], `roll-off quiet: the push after ${what} carries the roller's deadline`);
  };
  await until(start + 0.5 * TURN);
  // The other person chats.
  let t = Date.now();
  cs[B].send({ type: "chat", text: "B waits" });
  await cs[A].until(() => cs[A].inbox.some((m) => m.type === "chat" && m.text === "B waits"), "roll-off quiet: the other person's chat line");
  await same("the other person's chat line", t, (r) => r.chat.some((l) => l.text === "B waits"));
  // The other person drops and rejoins.
  t = Date.now();
  cs[B].ws.terminate();
  await cs[A].until(() => cs[A].logs.includes(`${nameOf(crq, B)} lost connection.`), "roll-off quiet: the other person drops");
  await same("the other person's drop", t);
  // #1702: the host says "is back." before the rejoin's push, on the same socket, so count the pushes up to that line: a
  // late push from the drop comes before it.
  const from = cs[A].inbox.length;
  t = Date.now();
  cs[B] = await client(code, B);
  const backAt = await cs[A].until(() => {
    const i = cs[A].inbox.findIndex((m, j) => j >= from && m.type === "log" && m.text === `${nameOf(crq, B)} is back.`);
    return i >= 0 && i + 1;
  }, "roll-off quiet: the other person is back");
  let n = cs[A].inbox.slice(0, backAt).filter((m) => m.type === "state").length;
  await pushed("the other person's rejoin", n);
  await same("the other person's rejoin", t);
  // A timer vote that fails: the roller asks for more time, the other person votes no.
  const ext = cs[A].state.turnExtension;
  eq([ext.target, ext.used], [A, false], "roll-off quiet: the vote targets the roller");
  n = cs[A].states.length;
  t = Date.now();
  cs[A].send({ type: "turnExtensionAsk", target: A, key: ext.key });
  await pushed("the vote opening", n, (s) => s.turnExtension?.vote);
  await same("the vote opening", t);
  const ballot = cs[A].state.turnExtension.vote;
  eq(ballot.voters, [B], "roll-off quiet: the other person is the only voter");
  n = cs[A].states.length;
  t = Date.now();
  cs[B].send({ type: "turnExtensionAnswer", voteId: ballot.id, yes: false });
  await pushed("the failed vote", n, (s) => s.turnExtension?.result?.outcome === "failed");
  await same("the failed vote", t);
  // The roller chats.
  t = Date.now();
  cs[A].send({ type: "chat", text: "A waits" });
  await cs[B].until(() => cs[B].inbox.some((m) => m.type === "chat" && m.text === "A waits"), "roll-off quiet: the roller's chat line");
  await same("the roller's chat line", t, (r) => r.chat.some((l) => l.text === "A waits"));
  // The roller drops and rejoins past TOTAL - TURN into its roll, so its new window ends at its budget's end.
  await until(start + TOTAL - TURN + 50);
  cs[A].ws.terminate();
  await saved(code, (r) => r.seats.find((x) => x.pid === A).turnDeadline === null, "roll-off quiet: the dropped roller is disarmed");
  cs[A] = await client(code, A);
  const s = cs[A].state;
  eq([s.game.seq, s.turnPlayer, s.turnDeadline], [crq.seq, A, start + TOTAL], "roll-off quiet: the roller's rejoin arms what its budget has left");
  const back = await seatAt(code, A, s);
  eq([back.turnStartedAt, back.turnDeadline], [start, start + TOTAL], "roll-off quiet: the roller's rejoin keeps its budget start");
  for (const c of Object.values(cs)) c.ws.terminate();
  await saved(code, (r) => r.seats.find((x) => x.pid === A).turnDeadline === null, "roll-off quiet: both people gone, the roller is disarmed");
  console.log(`roll-off quiet: ${code}, two people and a bot, the roller ${Math.round(0.5 * TURN)} ms into its roll: a chat line, the other person's rejoin, a failed timer vote and its own chat line left its deadline and budget start exactly; its own rejoin kept the budget start`);
}


const t0 = Date.now();
try {
  host = await boot();
  let rolled;
  const seven = new Promise((r) => (rolled = r));
  // CS3's roll-off roll and CRO's and XRO's wait for the seven too; CS4, XS5 and CRQ roll no dice.
  const classicBots = Promise.all([classicBots3(rolled), seven.then(classicBots4), seven.then(setupFirst3), setupLast4(), setupExpanded5(), rollOffQuiet(), seven.then(() => rollOffTie("CRO", cro, "roll-off tie, three seats")), seven.then(() => rollOffTie("XRO", xro, "roll-off tie, five seats"))]);
  classicBots.catch((err) => {
    console.error(err);
    if (host) console.error(host.err.slice(-2000));
    process.exit(1);
  });
  const rematch = seven.then(classicRematch);
  rematch.catch((err) => {
    console.error(err);
    if (host) console.error(host.err.slice(-2000));
    process.exit(1);
  });

  // ---- 6. Classic first: the behaviour every expanded check is compared against. ----
  // After CB3's seven, like every other room: the dice are shared, and no room may roll while that seven is queued.
  await seven;
  {
    const g = tri;
    const [A, B, C] = [0, 1, 2].map((i) => at(g, i));
    const cs = await seatAll("CTRI", [A, B, C]);
    let s = newest(cs);
    eq(s.turnPlayer, A, "classic: the window is on the seat in its action phase");
    await fresh("CTRI", A, s, "classic: a full window");
    // A acts late in its window: the next window is capped by the budget, and a drop and rejoin keeps it.
    const started = (await saved("CTRI", (r) => r.seats.find((x) => x.pid === A).turnStartedAt)).seats.find((x) => x.pid === A).turnStartedAt;
    await sleep(Math.max(0, started + 0.6 * TURN - Date.now()));
    cs[A].send({ type: "tradeBank", give: "timber", take: "ore" });
    s = await settled(cs, (x) => x.game.seq > g.seq, "classic bank trade");
    near(s.turnDeadline, started + TOTAL, "classic: after an action the window is capped by the budget");
    const before = s.turnDeadline;
    cs[A].ws.terminate();
    await cs[B].until(() => cs[B].logs.includes(`${nameOf(g, A)} lost connection.`), "classic: the seat drops");
    eq((await saved("CTRI", (r) => r.seats.find((x) => x.pid === A).turnDeadline === null, "classic: the dropped seat is disarmed")).seats.find((x) => x.pid === A).turnStartedAt, started, "classic: a dropped seat keeps its budget's start");
    cs[A] = await client("CTRI", A);
    s = cs[A].state;
    near(s.turnDeadline, before, "classic: a rejoin keeps the deadline when the budget binds");
    eq(seatFile("CTRI", A).turnStartedAt, started, "classic: a rejoin keeps the budget's start");
    // A idles: the timer passes.
    s = await settled(cs, (x) => x.game.current === B, "classic: A times out");
    near(Date.now(), before, "classic: the timeout lands on the deadline");
    ok(cs[B].logs.includes(tooLong(g, A)), "classic: the table hears the timeout");
    eq([s.game.phase, s.turnPlayer], ["roll", B], "classic: the next seat rolls next and its window runs");
    await fresh("CTRI", B, s, "classic: the next seat gets a full window");
    const bStart = s.turnDeadline - TURN;
    await saved("CTRI", (r) => r.game.current === B && r.seats.find((x) => x.pid === A).turnStartedAt === null, "classic: the passed seat's budget is cleared");
    // B idles twice: the timer rolls, then passes.
    s = await settled(cs, (x) => x.game.phase === "main" && x.game.current === B, "classic: B's roll times out");
    near(s.turnDeadline, bStart + TOTAL, "classic: after the timer's roll the seat's window is what its budget has left");
    s = await settled(cs, (x) => x.game.current === C, "classic: B's action phase times out");
    eq(s.game.phase, "roll", "classic: a pass");
    const ext = `${s.game.turn}:${C}:play`;
    await saved("CTRI", (r) => r.game.current === C && r.seats.every((x) => x.extension?.key === ext), `classic: the extension key is "${ext}", with no activation`);
    checks++;
    for (const c of Object.values(cs)) c.ws.terminate();
    console.log(`classic: CTRI times out ${nameOf(g, A)} in the action phase (passes), rolls then passes for ${nameOf(g, B)}, windows ${TURN} ms, a rejoin keeps the capped deadline, extension key "${ext}"`);
  }

  // ---- 1 and 2 on five seats, after CB3's seven. ----
  await seven;
  {
    const g = five;
    const pids = g.players.map((p) => p.id);
    const [P, M, Q] = [at(g, 0), at(g, 3), at(g, 1)];
    const cs = await seatAll("XFIV", pids);
    let s = newest(cs);
    eq([s.game.role, s.turnPlayer], ["primary", P], "five: the window is on the primary");
    for (const c of Object.values(cs)) eq([c.state.turnPlayer, c.state.legal.actions.length > 0], [P, c.pid === P], `five: ${c.pid} sees the primary's window, and only the primary may act`);
    const passed = Date.now();
    cs[P].send({ type: "pass" });
    s = await settled(cs, (x) => x.game.role === "partner", "five: the partner starts");
    eq([s.game.current, s.turnPlayer], [M, M], "five: the window follows the partner");
    await fresh("XFIV", M, s, "five: the partner gets a full window", passed);
    const r = await saved("XFIV", (x) => x.game.role === "partner" && x.seats.find((y) => y.pid === M).turnDeadline);
    eq([r.seats.find((y) => y.pid === P).turnDeadline, r.seats.find((y) => y.pid === P).turnStartedAt], [null, null], "five: the primary's window and budget are cleared");
    eq(r.seats.filter((y) => y.turnDeadline).map((y) => y.pid), [M], "five: only the partner's window is armed");
    const deadline = s.turnDeadline;
    s = await settled(cs, (x) => x.game.role === "primary" && x.game.current === Q, "five: the partner times out");
    near(Date.now(), deadline, "five: the partner's timeout lands on its deadline");
    ok(cs[P].logs.includes(tooLong(g, M)), "five: the table hears the partner's timeout");
    eq([s.game.phase, s.turnPlayer], ["roll", Q], "five: a partner timeout passes to the next primary, whose window runs");
    await fresh("XFIV", Q, s, "five: the next primary gets a full window", deadline - TOL);
    for (const c of Object.values(cs)) c.ws.terminate();
    console.log(`five: XFIV window on primary ${P}, then partner ${M} (primary cleared), partner timeout after ${TURN} ms passes to primary ${Q}`);
  }

  // ---- 5. A seat's budget restarts per activation, though bots played every activation in between. ----
  {
    const g = lone;
    const H = at(g, 3);
    const cs = await seatAll("XBOT", [H]);
    let s = cs[H].state;
    eq([s.game.role, s.game.current, s.turnPlayer], ["partner", H, H], "bots: the person's partner window runs");
    const started = (await saved("XBOT", (r) => r.seats.find((x) => x.pid === H).turnStartedAt)).seats.find((x) => x.pid === H).turnStartedAt;
    await sleep(Math.max(0, started + 0.8 * TURN - Date.now()));
    const passed = Date.now();
    cs[H].send({ type: "pass" });
    s = await cs[H].until(() => cs[H].state.game.role === "primary" && cs[H].state.game.current === H && cs[H].state, "bots: four bot activations, then the person is primary");
    eq(s.game.activation, g.activation + 5, "bots: four bot activations ran in between");
    await fresh("XBOT", H, s, "bots: the person's primary activation gets a full window, not what its partner budget left", passed);
    const f = await saved("XBOT", (r) => r.game.activation === g.activation + 5);
    ok(f.seats.find((x) => x.pid === H).turnStartedAt >= started + 0.8 * TURN, "bots: the budget restarted with the activation", f.seats.find((x) => x.pid === H).turnStartedAt - started);
    cs[H].ws.terminate();
    console.log(`bots: XBOT ${H} passed its partner activation ${Math.round(0.8 * TURN)} ms in; after 4 bot activations its primary window is ${left(s)} ms`);
  }

  // ---- 5. An extension granted on a seat's partner activation is not in force on its primary activation, same round. ----
  // (The other way round cannot be set up: between a seat's primary and its partner activation in one round every other
  // seat acts, so none is left to vote without a push in between; XSIX checks the partner-to-primary case with people.)
  {
    const g = ext;
    const [V, H] = [at(g, 0), at(g, 3)];
    const cs = await seatAll("XEXT", [V, H]);
    let s = cs[H].state;
    eq([s.game.role, s.game.current, s.turnExtension.target, s.turnExtension.used], ["partner", H, H, false], "extension: the partner's window runs, its extension unused");
    const plain = s.turnDeadline;
    const token = s.turnExtension.key;
    cs[V].send({ type: "turnExtensionAsk", target: H, key: token });
    s = await cs[H].until(() => cs[H].state.turnExtension?.result?.outcome === "passed" && cs[H].state, "extension: the vote passes");
    near(s.turnDeadline, plain + EXTRA, "extension: the partner's window grew by the extension", 50);
    const passed = Date.now();
    cs[H].send({ type: "pass" });
    s = await cs[H].until(() => cs[H].state.game.role === "primary" && cs[H].state.game.current === H && cs[H].state, "extension: bots play two paired turns, then the person is primary");
    eq([s.game.turn, s.game.activation], [g.turn, g.activation + 5], "extension: the primary activation is in the same round, four bot activations later");
    eq([s.turnExtension.target, s.turnExtension.used, s.turnExtension.key === token], [H, false, false], "extension: the primary activation has its own unspent extension");
    const seat = await fresh("XEXT", H, s, "extension: the primary activation gets a plain window", passed);
    eq(seat.extension.extra, 0, "extension: no granted time carried into the primary activation");
    cs[V].send({ type: "turnExtensionAsk", target: H, key: s.turnExtension.key });
    await cs[H].until(() => cs[H].state.turnExtension?.vote || cs[H].state.turnExtension?.result?.outcome === "passed", "extension: the primary activation can ask again");
    checks++;
    for (const c of Object.values(cs)) c.ws.terminate();
    console.log(`extension: XEXT ${H}'s partner extension (+${EXTRA} ms) is not in force on its primary activation in round ${g.turn}, which may ask again`);
  }

  // ---- 5. A bot that was a partner earlier in the round still asks on its own turn. ----
  {
    const g = asks;
    const people = g.players.map((p) => p.id).filter((pid) => pid !== asker);
    const cs = await seatAll("XASK", people);
    const P = at(g, 0);
    // P passes; the bot's partner activation passes; then P+1 and P+2 roll and pass, each with its partner passing.
    const step = async (pid, type) => {
      const seq = cs[pid].state.game.seq;
      cs[pid].send({ type });
      await settled(cs, (x) => x.game.seq > seq, `${pid} ${type}`);
    };
    await step(P, "pass");
    let s = newest(cs);
    eq([s.game.role, s.game.current, s.game.primary], ["primary", at(g, 1), at(g, 1)], "ask: the bot's partner activation passed");
    for (const i of [1, 2]) {
      await step(at(g, i), "roll");
      await step(at(g, i), "pass");
      await step(at(g, i + 3), "pass");
    }
    s = newest(cs);
    eq([s.game.turn, s.game.primary, s.game.role], [g.turn, asker, "primary"], "ask: the bot is the primary in the same round");
    const offer = await cs[P].until(() => cs[P].inbox.find((m) => m.type === "tradeOffer" && m.from === asker), "ask: the bot asks the table");
    eq([offer.give, offer.want], [{ timber: 1 }, { grain: 1 }], "ask: the bot's ask");
    for (const c of Object.values(cs)) c.ws.terminate();
    console.log(`ask: XASK bot ${asker} passed as ${P}'s partner, then asked the table on its own turn in round ${g.turn}`);
  }

  await classicBots;
  await rematch;

  // ---- 1 to 5 on six seats, with a restart mid discard and mid partner activation. ----
  {
    const g = six;
    const pids = g.players.map((p) => p.id);
    const [P1, P2, M1] = [at(g, 0), at(g, 1), at(g, 3)];
    let cs = await seatAll("XSIX", pids);
    let s = newest(cs);
    eq([s.game.role, s.turnPlayer], ["primary", P1], "six: the window is on the primary");
    const passed = Date.now();
    cs[P1].send({ type: "pass" });
    s = await settled(cs, (x) => x.game.role === "partner", "six: the partner starts");
    eq([s.game.current, s.turnPlayer], [M1, M1], "six: the window follows the partner");
    await fresh("XSIX", M1, s, "six: the partner gets a full window", passed);
    let r = await saved("XSIX", (x) => x.game.role === "partner" && x.seats.find((y) => y.pid === M1).turnStartedAt);
    eq([r.seats.find((y) => y.pid === P1).turnDeadline, r.seats.find((y) => y.pid === P1).turnStartedAt], [null, null], "six: the primary's window and budget are cleared");
    const started = r.seats.find((y) => y.pid === M1).turnStartedAt;
    // 4. The partner trades late in its window (so the budget caps its next one), drops, and rejoins.
    await sleep(Math.max(0, started + 0.6 * TURN - Date.now()));
    let seq = s.game.seq;
    cs[M1].send({ type: "tradeBank", give: "timber", take: "ore" });
    s = await settled(cs, (x) => x.game.seq > seq, "six: the partner's bank trade");
    eq(cs[M1].state.game.players.find((p) => p.id === M1).resources.ore, 1, "six: a partner may trade with the bank");
    near(s.turnDeadline, started + TOTAL, "six: after the partner's action its window is capped by the activation's budget");
    const before = s.turnDeadline;
    await sleep(Math.max(0, started + 0.75 * TURN - Date.now()));
    const remaining = before - Date.now();
    cs[M1].ws.terminate();
    await cs[P1].until(() => cs[P1].logs.includes(`${nameOf(g, M1)} lost connection.`), "six: the partner drops");
    await saved("XSIX", (x) => x.seats.find((y) => y.pid === M1).turnDeadline === null, "six: the dropped partner is disarmed");
    await sleep(200);
    cs[M1] = await client("XSIX", M1);
    s = cs[M1].state;
    eq([s.game.current, s.game.role, s.turnPlayer], [M1, "partner", M1], "six: back on its partner activation, the window is the partner's");
    near(s.turnDeadline, before, "six: a reconnect mid partner activation keeps the deadline");
    near(left(s), remaining - 200, "six: and so the remaining time");
    eq(seatFile("XSIX", M1).turnStartedAt, started, "six: a reconnect keeps the budget's start");
    // 2. The partner times out at the budget: a pass to the next primary.
    s = await settled(cs, (x) => x.game.role === "primary" && x.game.current === P2, "six: the partner times out");
    near(Date.now(), before, "six: the partner's timeout lands on its deadline");
    ok(cs[P1].logs.includes(tooLong(g, M1)), "six: the table hears the partner's timeout");
    eq([s.game.phase, s.turnPlayer], ["roll", P2], "six: the next primary rolls next");
    await fresh("XSIX", P2, s, "six: the next primary gets a full window", before - TOL);
    const p2Start = s.turnDeadline - TURN;
    // A primary timeout as classic: a roll, a fresh window, then a pass to its partner.
    s = await settled(cs, (x) => x.game.phase === "main" && x.game.current === P2, "six: the primary's roll times out");
    ok(cs[P1].logs.includes(tooLong(g, P2)), "six: the table hears the primary's timeout");
    eq(s.game.dice, [3, 3], "six: the timer rolled");
    near(s.turnDeadline, p2Start + TOTAL, "six: after the timer's roll the primary's window is what its budget has left, as classic");
    const J = at(g, 4);
    s = await settled(cs, (x) => x.game.role === "partner" && x.game.current === J, "six: the primary's action phase times out");
    eq(s.turnPlayer, J, "six: a primary timeout in the action phase passes to its partner");
    // 5. J's partner activation gets more time by vote; J's primary activation later this round has its own.
    const vote = s.turnExtension;
    const plain = s.turnDeadline;
    eq([vote.target, vote.used], [J, false], "six: the extension targets the partner");
    cs[P1].send({ type: "turnExtensionAsk", target: J, key: vote.key });
    const ballot = await cs[P2].until(() => cs[P2].state.turnExtension?.vote, "six: a vote opens");
    for (const pid of pids) if (pid !== J && pid !== P1) cs[pid].send({ type: "turnExtensionAnswer", voteId: ballot.id, yes: true });
    s = await cs[J].until(() => cs[J].state.turnExtension?.result?.outcome === "passed" && cs[J].state, "six: the vote passes");
    near(s.turnDeadline, plain + EXTRA, "six: the partner's window grew by the extension", 50);
    cs[J].send({ type: "pass" });
    await settled(cs, (x) => x.game.role === "primary" && x.game.current === at(g, 2), "six: J passes");
    for (const i of [2, 3]) {
      const p = at(g, i);
      cs[p].send({ type: "roll" });
      await settled(cs, (x) => x.game.phase === "main" && x.game.current === p, `${p} rolls`);
      cs[p].send({ type: "pass" });
      await settled(cs, (x) => x.game.current === at(g, i + 3), `${p} passes`);
      cs[at(g, i + 3)].send({ type: "pass" });
      await settled(cs, (x) => x.game.current === at(g, i + 1), `${at(g, i + 3)} passes`);
    }
    s = newest(cs);
    eq([s.game.turn, s.game.primary, s.game.phase], [g.turn, J, "roll"], "six: J is the primary in the same round");
    eq([s.turnExtension.target, s.turnExtension.used, s.turnExtension.key === vote.key], [J, false, false], "six: J's primary activation has its own unspent extension");
    await fresh("XSIX", J, s, "six: J's primary activation gets a plain window");
    // 3. A seven while players 1, 2 and 5 hold more than seven cards.
    const over = [1, 2, 5].map((i) => at(g, i));
    const handOf = (pid) => cs[pid].state.game.players.find((p) => p.id === pid).resources;
    queueDice(3, 4);
    cs[J].send({ type: "roll" });
    s = await settled(cs, (x) => x.game.phase === "discard", "six: a seven");
    const owe = Object.keys(s.game.discardNeeded).sort();
    ok(over.every((pid) => owe.includes(pid)), "six: every seat over seven owes a discard", owe);
    for (const pid of pids) {
      const l = cs[pid].state.legal;
      if (owe.includes(pid)) eq([l.discard, l.actions, l.outpost, l.path, l.stronghold], [Math.floor(total(handOf(pid)) / 2), ["discard"], [], [], []], `six: ${pid} may only discard`);
      else eq([l.discard, l.actions, l.outpost, l.path, l.stronghold], [0, [], [], [], []], `six: ${pid} has nothing to do, no build choice`);
    }
    r = await saved("XSIX", (x) => x.game.phase === "discard" && owe.every((pid) => x.seats.find((y) => y.pid === pid).turnDeadline));
    const windows = Object.fromEntries(owe.map((pid) => [pid, r.seats.find((y) => y.pid === pid).turnDeadline]));
    eq(r.seats.filter((y) => y.turnDeadline).map((y) => y.pid).sort(), owe, "six: a window for each seat that owes a discard, and no other");
    for (const pid of owe) near(windows[pid] - s.serverNow, TURN, `six: ${pid}'s discard window is a full one`);
    ok(owe.includes(s.turnPlayer), "six: the countdown shows one of the discarding seats", s.turnPlayer);
    // One discards on its own; the other windows do not move.
    const [D0, ...rest] = owe;
    await sleep(0.1 * TURN);
    cs[D0].send({ type: "discard", cards: discardOf(handOf(D0), s.game.discardNeeded[D0]) });
    r = await saved("XSIX", (x) => !(D0 in x.game.discardNeeded) && x.seats.find((y) => y.pid === D0).turnDeadline === null, "six: D0 discarded");
    for (const pid of rest) eq(r.seats.find((y) => y.pid === pid).turnDeadline, windows[pid], `six: ${pid}'s window is untouched by another seat's discard`);
    // 4. Kill -9 mid discard; every remaining deadline comes back.
    const held = Object.fromEntries(rest.map((pid) => [pid, total(handOf(pid))]));
    await kill9();
    const down = Date.now();
    host = await boot();
    cs = await seatAll("XSIX", pids);
    const back = Date.now();
    r = await saved("XSIX", (x) => rest.every((pid) => x.seats.find((y) => y.pid === pid).turnDeadline), `six: windows re-armed after the restart (down ${back - down} ms, ${Math.min(...rest.map((pid) => windows[pid])) - back} ms left)`);
    for (const pid of rest) near(r.seats.find((y) => y.pid === pid).turnDeadline, windows[pid], `six: ${pid}'s discard deadline survives the restart`, 50);
    eq(r.seats.filter((y) => y.turnDeadline).map((y) => y.pid).sort(), rest, "six: no other window is armed after the restart");
    s = await settled(cs, (x) => x.game.phase === "robber", "six: the other discards time out");
    near(Date.now(), Math.max(...rest.map((pid) => windows[pid])), "six: the last discard timeout lands on its deadline");
    for (const pid of rest) {
      ok(cs[J].logs.includes(tooLong(g, pid)), `six: the table hears ${pid}'s timeout`);
      eq(total(handOf(pid)), held[pid] - Math.floor(held[pid] / 2), `six: ${pid}'s hand is halved as classic`);
    }
    eq([s.game.current, s.turnPlayer], [J, J], "six: the wayfarer move is the primary's, and its window runs");
    // The primary's wayfarer move times out (the bot moves it), then its action phase passes to its partner.
    s = await settled(cs, (x) => x.game.phase === "main" && x.game.current === J, "six: the wayfarer move times out");
    const W = at(g, 4 + 3);
    s = await settled(cs, (x) => x.game.role === "partner" && x.game.current === W, "six: J's action phase times out");
    // 4. Kill -9 mid partner activation: its remaining deadline and budget come back.
    await sleep(0.3 * TURN);
    r = await saved("XSIX", (x) => x.game.role === "partner" && x.seats.find((y) => y.pid === W).turnDeadline);
    const [deadline, budget] = [r.seats.find((y) => y.pid === W).turnDeadline, r.seats.find((y) => y.pid === W).turnStartedAt];
    near(deadline, s.turnDeadline, "six: the saved partner deadline is the one every seat counts down", 5);
    await kill9();
    host = await boot();
    cs = await seatAll("XSIX", pids);
    s = newest(cs);
    eq([s.game.role, s.game.current, s.turnPlayer], ["partner", W, W], "six: after the restart the partner's window runs");
    near(s.turnDeadline, deadline, "six: the partner's deadline survives the restart", 50);
    eq(seatFile("XSIX", W).turnStartedAt, budget, "six: the partner's budget survives the restart");
    s = await settled(cs, (x) => x.game.role === "primary" && x.game.current === at(g, 5), "six: the partner times out after the restart");
    near(Date.now(), deadline, "six: on the saved deadline");
    for (const c of Object.values(cs)) c.ws.terminate();
    console.log(`six: XSIX partner ${M1} reconnected with its remaining time kept and timed out on its budget; primary ${P2} timed out roll then pass; ${J}'s partner extension stayed off its primary activation; discards by ${owe.join(" ")} with separate windows, kept through a kill -9; partner ${W}'s deadline kept through a kill -9`);
  }

  console.log(`expanded-timers-prove: ${checks} checks passed in ${((Date.now() - t0) / 1000).toFixed(1)} s (TURN_MS ${TURN}, TURN_TOTAL_MS ${TOTAL}; 5 and 6 seats beside a classic room)`);
  process.exit(0);
} catch (err) {
  console.error(err);
  if (host) console.error(host.err.slice(-2000));
  process.exit(1);
}
