// #3115: host rules that no other proof noticed the loss of. scripts/plant-faults.mjs (docs/plant-faults.md) found them by
// putting one fault at a time into host.mjs. One real host serves a table for each check, and the checks run side by side.
//  1. A counter-offer is taken back only by the player who made it.
//  2. Only the player whose turn it is can open a trade offer.
//  3. A bot's answer to an offer is dropped once the seat's player is back.
//  4. An old connection that closes late does not drop the player who is already back on a new one.
//  5. A socket that left its table can do nothing more there.
//  6. Only the table's host picks the target, and only 7 or 10.
//  7. A counter-offer for goods that are not whole counts is refused.
//  8. A damaged five or six player save is set aside, never served, and the tables beside it still open.
//  9. Two bots waiting to say Yes: the first takes the offer and the second does nothing.
// 10. The bot help a player had stays on the result of a game that ended just before a restart.
// 11. Bot help and bot seats of the last game are not carried into the next one.
// 12. Cancelling an old offer leaves the newer one open.
// 13. A deleted profile leaves a saved game's file even when its seat is already gone.
// 14. A finished game that does not count says so.
// 15. The buttons a player is offered match the pieces they have left and the part of the turn.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction, shouldAcceptTrade } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { PLAYER_COLORS, RESOURCES } from "../src/lib/game/types.ts";

const BOT_ANSWER_MS = 1000; // a bot answers 1 to 2 s after an offer opens
const root = mkdtempSync(path.join(tmpdir(), "emberisle-gaps-"));
let host = null;
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
setTimeout(() => {
  console.log("FAIL the proof ran past 60 s");
  process.exit(1);
}, 60_000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ok, what, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await ok();
    if (got) return got;
    if (Date.now() > end) assert.fail(`waited ${ms} ms for ${what}`);
    await sleep(5);
  }
}

const ROOMS = path.join(root, "rooms");
const RESULTS = path.join(root, "results");
const PROFILES = path.join(root, "profiles");
for (const dir of [ROOMS, RESULTS, PROFILES]) mkdirSync(dir);
const fileOf = (code) => path.join(ROOMS, `${code}.json`);
const readRoom = (code) => JSON.parse(readFileSync(fileOf(code), "utf8"));

async function start() {
  const proc = (host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: ROOMS, RESULTS_DIR: RESULTS, PROFILES_DIR: PROFILES, SAVE_MS: "20", RESULT_FAULT: "", ACT_CAP: "1000", ACT_RATE: "1000", TURN_MS: "60000", GRACE_MS: "60000", HOLD_MS: "60000", LOBBY_HOLD_MS: "60000", BOT_ANSWER_MS: String(BOT_ANSWER_MS), PEOPLE_FIRST_MS: "30000" },
    stdio: ["ignore", "pipe", "pipe"],
  }));
  const h = { proc, out: "", err: "" };
  proc.stdout.on("data", (x) => (h.out += x));
  proc.stderr.on("data", (x) => (h.err += x));
  h.port = await until(() => {
    if (proc.exitCode !== null) assert.fail(`the host exited ${proc.exitCode} before listening: ${h.err}`);
    return Number(h.out.match(/listening (\d+)/)?.[1]);
  }, "the host to listen", 20_000);
  return h;
}

const openSockets = async (h) => (await (await fetch(`http://127.0.0.1:${h.port}/metrics`)).json()).gauges.sockets;

async function socket(h) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}`);
  const c = { ws, inbox: [], state: null };
  ws.on("error", () => {});
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "state") c.state = m;
    c.inbox.push(m);
  });
  c.next = (type, ok = () => true) => until(() => c.inbox.find((m) => m.type === type && ok(m)), `a ${type} message`);
  c.send = (m) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: randomUUID(), ...m }));
  // Sends `m` and returns the first error that comes back.
  c.refused = async (m) => {
    const from = c.inbox.length;
    c.send(m);
    return (await until(() => c.inbox.slice(from).find((x) => x.type === "error"), `an error for ${m.type}`)).message;
  };
  // Everything this socket is told up to the host's answer to a chat sent now.
  c.settle = async () => {
    const text = randomUUID();
    c.send({ type: "chat", text });
    await c.next("chat", (m) => m.text === text);
    return c.inbox;
  };
  await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
  return c;
}
async function client(h, hello) {
  const c = await socket(h);
  c.send({ type: "hello", caps: ["counter", "expanded"], ...hello });
  return c;
}
const secret = (code, i) => `${code}-p${i}-secret`;
// The seats `who` of a seeded table, all of them back and up to date.
async function sit(h, code, who) {
  const cs = [];
  for (const i of who) {
    cs.push(await client(h, { code, secret: secret(code, i) }));
    await cs.at(-1).next("state");
  }
  for (const c of cs) await c.settle();
  return cs;
}

// A game on its first turn: p0 is to act in `main` with no cards in anyone's hand.
function game(names, make = createGame) {
  let g = make({ humans: names.map((name) => ({ name })), bots: 0, seed: 17 });
  while (g.phase !== "roll") {
    const r = applyAction(g, g.current, chooseBotAction(g, g.current));
    assert.ifError(r.error);
    g = r.state;
  }
  if (make === createExpandedGame) return g;
  g.players.sort((a, b) => a.id.localeCompare(b.id));
  g.players.forEach((p, i) => (p.name = names[i]));
  for (const p of g.players) for (const r of RESOURCES) p.resources[r] = 0;
  g.current = "p0";
  g.phase = "main";
  g.dice = [3, 4];
  return g;
}
const hand = (g, i, goods) => Object.assign(g.players[i].resources, goods);
const toBot = (g, i) => Object.assign(g.players[i], { kind: "bot", name: `${g.players[i].name} (bot)` });
const seatsOf = (g, code) => g.players.map((p, i) => ({ id: `s${i}`, name: p.name.replace(" (bot)", ""), color: p.color ?? PLAYER_COLORS[i], ready: true, pid: p.id, secret: secret(code, i) }));
const rosterOf = (seats, more = {}) => ({ v: 1, gameId: randomUUID(), startedAt: Date.now() - 60_000, policy: 1, eligible: true, players: seats.map((s) => ({ pid: s.pid, seat: s.id, profileId: null, name: s.name, color: s.color, kind: "human" })), ...more });
function seed(code, g, more = {}) {
  const seats = more.seats ?? seatsOf(g, code);
  writeFileSync(fileOf(code), JSON.stringify({ code, host: "s0", next: 6, chat: [], chatSeq: 0, game: g, seats, shape: 3, savedAt: Date.now(), ...more }));
}
const NAMES = ["Ember", "Tide", "Pine", "Rain"];
const over = (g) => Object.assign(g, { phase: "over", winner: "p0" });
const tradeId = (c, n) => until(() => c.inbox.filter((m) => m.type === "tradeOffer")[n], `offer ${n + 1}`).then((m) => m.tradeId);

// One profile, and one that was deleted, in the store's own shape.
const PLAYER = randomUUID();
const DELETED = randomUUID();
const now = Date.now();
const pin = { alg: "scrypt", N: 16384, r: 8, p: 1, salt: "c2FsdA==", hash: "aGFzaA==" };
const profile = { id: PLAYER, displayName: "Ember", login: "ember-1", color: PLAYER_COLORS[0], backupColor: PLAYER_COLORS[1], catchphrase: "", winSongId: null, mediaKey: null, createdAt: now, updatedAt: now, pin, guard: { times: [], pending: {}, lifetime: 0 } };
writeFileSync(path.join(PROFILES, "profiles.json"), JSON.stringify({ schemaVersion: 1, profiles: { [PLAYER]: profile }, logins: { [profile.login]: PLAYER }, reservedLogins: {}, tombstones: { [DELETED]: now }, devices: {}, unknownLogins: {} }));

const checks = [];
const check = (name, prepare) => checks.push({ name, run: prepare() });

check("1 a counter-offer is taken back only by its maker", () => {
  const g = game(NAMES.slice(0, 3));
  hand(g, 0, { timber: 2 });
  hand(g, 1, { clay: 1 });
  seed("GAPA", g);
  return async (h) => {
    const [a, b, c] = await sit(h, "GAPA", [0, 1, 2]);
    a.send({ type: "tradeAsk", give: { timber: 1 }, want: { wool: 1 } });
    const id = await tradeId(b, 0);
    b.send({ type: "tradeCounter", tradeId: id, give: { timber: 2 }, want: { clay: 1 } });
    const { counterId } = await c.next("tradeCounter");
    assert.equal(await c.refused({ type: "tradeCounterCancel", tradeId: id, counterId }), "Offer is gone.");
    a.send({ type: "tradeCounterAnswer", tradeId: id, counterId, yes: true });
    assert.equal((await a.next("tradeClosed")).taker, "p1", "the counter-offer was still open for the asker");
  };
});

check("2 only the player whose turn it is opens an offer", () => {
  const g = game(NAMES.slice(0, 3));
  hand(g, 0, { timber: 1 });
  hand(g, 1, { clay: 1 });
  seed("GAPB", g);
  return async (h) => {
    const [a, b] = await sit(h, "GAPB", [0, 1, 2]);
    a.send({ type: "tradeAsk", give: { timber: 1 }, want: { clay: 1 } });
    const id = await tradeId(b, 0);
    assert.equal(await b.refused({ type: "tradeAsk", give: { clay: 1 }, want: { timber: 1 } }), "Cannot trade now.");
    b.send({ type: "tradeAnswer", tradeId: id, yes: true });
    assert.equal((await a.next("tradeClosed")).taker, "p1", "the offer of the player whose turn it is was still open");
  };
});

check("3 a bot's answer is dropped once the player is back", () => {
  const g = game(NAMES.slice(0, 3));
  hand(g, 0, { timber: 1 });
  hand(g, 2, { clay: 1 });
  toBot(g, 2);
  seed("GAPC", g);
  return async (h) => {
    const [a] = await sit(h, "GAPC", [0, 1]);
    const back = await socket(h);
    a.send({ type: "tradeAsk", give: { timber: 1 }, want: { clay: 1 } });
    const id = await tradeId(a, 0);
    back.send({ type: "hello", code: "GAPC", secret: secret("GAPC", 2), caps: ["counter"] });
    await back.next("tradeOffer");
    await sleep(2 * BOT_ANSWER_MS + 300);
    assert.deepEqual((await a.settle()).filter((m) => m.type === "tradeDeclined" || m.type === "tradeClosed"), [], "nobody answered for the player who is back");
    back.send({ type: "tradeAnswer", tradeId: id, yes: true });
    assert.equal((await a.next("tradeClosed")).taker, "p2");
  };
});

check("4 an old connection that closes late does not drop the player who is back", () => {
  seed("GAPD", game(NAMES.slice(0, 3)));
  return async (h) => {
    const [a, , old] = await sit(h, "GAPD", [0, 1, 2]);
    // The old page says goodbye and then stops reading, so on the host its connection is closing but not closed.
    old.ws.close();
    old.ws.pause();
    const back = await until(async () => {
      const c = await client(h, { code: "GAPD", secret: secret("GAPD", 2) });
      const first = await until(() => c.inbox.find((m) => m.type === "state" || m.type === "error"), "an answer to the rejoin");
      return first.type === "state" && c;
    }, "the player to be back");
    assert.ok(!a.inbox.some((m) => m.text === "Pine lost connection."), "the old connection had not closed yet");
    const sockets = await openSockets(h);
    old.ws.terminate();
    await until(async () => (await openSockets(h)) < sockets, "the host to see the old connection close");
    await back.settle();
    assert.ok(!(await a.settle()).some((m) => m.text === "Pine lost connection."), "the player who is back was dropped");
  };
});

check("5 a socket that left its table can do nothing more there", () => async (h) => {
  const a = await client(h, { name: "Ember" });
  const { code } = await a.next("welcome");
  const b = await client(h, { name: "Tide", code });
  await b.next("welcome");
  b.send({ type: "leave" });
  await a.next("log", (m) => m.text === "Tide left.");
  assert.equal(await b.refused({ type: "chat", text: "still here" }), "not ready");
  assert.ok(!(await a.settle()).some((m) => m.type === "chat" && m.text === "still here"), "a player who left still talks at the table");
});

check("6 only the table's host picks the target, 7 or 10", () => async (h) => {
  const a = await client(h, { name: "Ember" });
  const { code } = await a.next("welcome");
  const b = await client(h, { name: "Tide", code });
  await b.next("welcome");
  assert.equal(await b.refused({ type: "setVictoryTarget", value: 7 }), "Only the host can choose the target.");
  for (const value of [0, 1, 8, 11, "7", null]) assert.equal(await a.refused({ type: "setVictoryTarget", value }), "Choose 7 or 10 points.", `a target of ${JSON.stringify(value)}`);
  await a.settle();
  assert.equal(a.inbox.findLast((m) => m.type === "seats").victoryTarget, 10, "the target did not move");
  for (const value of [7, 10]) {
    a.send({ type: "setVictoryTarget", value });
    await a.settle();
    assert.equal(a.inbox.findLast((m) => m.type === "seats").victoryTarget, value, `the host picks ${value}`);
  }
});

check("7 a counter-offer asks for whole counts of goods", () => {
  const g = game(NAMES.slice(0, 3));
  hand(g, 0, { timber: 2 });
  hand(g, 1, { clay: 1 });
  seed("GAPE", g);
  return async (h) => {
    const [a, b] = await sit(h, "GAPE", [0, 1, 2]);
    a.send({ type: "tradeAsk", give: { timber: 1 }, want: { wool: 1 } });
    const id = await tradeId(b, 0);
    for (const want of [{ clay: 1, ore: -1 }, { clay: 0.5 }, { clay: 1, gold: 1 }]) {
      assert.equal(await b.refused({ type: "tradeCounter", tradeId: id, give: { timber: 1 }, want }), "Bad trade.", `asking for ${JSON.stringify(want)}`);
    }
  };
});

// Each damage to a whole expanded save, and what the host says of it.
const DAMAGE = [
  ["a player missing", (g) => (g.players[2] = null), "bad players"],
  ["turn rules of another version", (g) => (g.variant.turns.version = 2), "unknown variant"],
  ["no list of waste tiles", (g) => (g.variant.wastes = { every: 0 }), "bad wastes"],
  ["one waste tile listed", (g) => g.variant.wastes.pop(), "bad wastes"],
  ["a number spiral from nowhere", (g) => (g.variant.spiral = { start: "9,9", direction: 1 }), "bad spiral"],
  ["a fortune deck that is not a list", (g) => (g.deck = { length: 0 }), "bad inventory"],
  ["a main player during setup", (g) => (delete g.role, delete g.activation, (g.phase = "setupSettle")), "no turn role after setup"],
  ["a turn count during setup", (g) => (delete g.role, delete g.primary, (g.phase = "setupSettle")), "no turn role after setup"],
  ["no turn role after setup", (g) => (delete g.role, delete g.primary, delete g.activation), "no turn role after setup"],
];
check("8 a damaged save is set aside and the tables beside it open", () => {
  const five = ["Ember", "Tide", "Pine", "Rain", "Sun"];
  const letter = (i) => String.fromCharCode(65 + i);
  const cases = DAMAGE.map(([name, damage, why], i) => {
    const g = game(five, createExpandedGame);
    damage(g);
    return { name, why, code: `BAD${letter(i)}`, g };
  });
  const classic = game(NAMES.slice(0, 3));
  classic.role = "primary";
  cases.push({ name: "six-player turns in a classic game", why: "paired-turn fields in a classic game", code: "BADZ", g: classic });
  for (const c of cases) seed(c.code, c.g, { seats: seatsOf({ players: five.slice(0, c.g.players.length).map((name, i) => ({ id: `p${i}`, name })) }, c.code) });
  // The same save with a sound spiral, and with none, opens.
  const good = game(five, createExpandedGame);
  good.variant.spiral = { start: good.hexes[0].id, direction: -1 };
  seed("FINE", good);
  const plain = game(five, createExpandedGame);
  delete plain.variant.spiral;
  seed("NOSP", plain);
  return async (h) => {
    for (const { name, why, code } of cases) {
      assert.ok(existsSync(`${fileOf(code)}.unsupported`), `${name}: the file is kept aside`);
      assert.ok(h.err.includes(`unsupported room file: ${code}.json (${why}`), `${name}: the host says "${why}"`);
      const c = await client(h, { code, secret: secret(code, 0) });
      assert.equal((await c.next("error")).message, "No table with that code", name);
    }
    await sit(h, "FINE", [0]);
    await sit(h, "NOSP", [0]);
  };
});

check("9 two bots waiting to say Yes make one trade", () => {
  const g = game(NAMES);
  const terms = { from: "p0", give: { timber: 1, wool: 1, grain: 1, ore: 1 }, want: { clay: 1 } };
  hand(g, 0, terms.give);
  hand(g, 1, { clay: 2 });
  hand(g, 2, { clay: 2 });
  toBot(g, 1);
  toBot(g, 2);
  // Bots of their own, with no player's seat behind them: a bot that stands in for a player always says No.
  seed("GAPF", g, { seats: seatsOf(g, "GAPF").filter((s) => s.pid === "p0" || s.pid === "p3") });
  return async (h) => {
    for (const bot of ["p1", "p2"]) assert.ok(shouldAcceptTrade(g, bot, terms), `${bot} wants this trade`);
    const [a, d] = await sit(h, "GAPF", [0, 3]);
    a.send({ type: "tradeAsk", give: terms.give, want: terms.want });
    const id = await tradeId(d, 0);
    await sleep(2 * BOT_ANSWER_MS + 300);
    d.send({ type: "tradeAnswer", tradeId: id, yes: false });
    await d.next("tradeClosed");
    const heard = await d.settle();
    assert.equal(heard.filter((m) => m.type === "tradeClosed" && m.taker).length, 1, "one bot took the offer");
    assert.deepEqual(heard.filter((m) => m.type === "error"), [], "the second Yes went wrong in the host");
  };
});

check("10 bot help stays on a result settled after a restart", () => {
  const g = over(game(NAMES.slice(0, 3)));
  const seats = seatsOf(g, "GAPG");
  seed("GAPG", g, { seats, roster: rosterOf(seats), assisted: ["p1"] });
  return async (h) => {
    const [a] = await sit(h, "GAPG", [0]);
    // Any change writes the table again, now with the result the host settled as it started.
    await a.settle();
    const { outcome } = await until(() => (readRoom("GAPG").chat.length ? readRoom("GAPG") : null), "the table to be saved");
    assert.deepEqual(outcome.players.map((p) => p.assisted), [false, true, false]);
  };
});

check("11 bot help and bot seats end with their game", () => {
  const g = over(game(NAMES));
  toBot(g, 1);
  seed("GAPH", g, { assisted: ["p1"], recoveryPids: ["p1"] });
  return async (h) => {
    const [a] = await sit(h, "GAPH", [0, 2, 3]);
    a.send({ type: "again" });
    await a.next("state", (m) => m.game.phase !== "over");
    await a.settle();
    const text = a.inbox.findLast((m) => m.type === "chat").text;
    const saved = await until(() => {
      const r = readRoom("GAPH");
      return r.chat.some((m) => m.text === text) && r;
    }, "the new game to be saved");
    assert.equal(saved.game.players.length, 3);
    assert.deepEqual([saved.assisted, saved.recoveryPids], [[], []], "the new game starts with no bot help");
  };
});

check("12 cancelling an old offer leaves the newer one open", () => {
  const g = game(NAMES.slice(0, 3));
  hand(g, 0, { timber: 2 });
  hand(g, 1, { clay: 1 });
  seed("GAPJ", g);
  return async (h) => {
    const [a, b] = await sit(h, "GAPJ", [0, 1, 2]);
    a.send({ type: "tradeAsk", give: { timber: 1 }, want: { ore: 1 } });
    const old = await tradeId(b, 0);
    a.send({ type: "tradeAsk", give: { timber: 1 }, want: { clay: 1 } });
    const id = await tradeId(b, 1);
    assert.equal(await a.refused({ type: "tradeCancel", tradeId: old }), "Offer is gone.");
    b.send({ type: "tradeAnswer", tradeId: id, yes: true });
    assert.equal((await a.next("tradeClosed", (m) => m.tradeId === id)).taker, "p1");
  };
});

check("13 a deleted profile leaves the file when its seat is gone", () => {
  const g = game(NAMES.slice(0, 3));
  const all = seatsOf(g, "GAPK");
  const roster = rosterOf(all);
  roster.players[2].profileId = DELETED;
  seed("GAPK", g, { seats: all.slice(0, 2), roster });
  return async (h) => {
    assert.ok(!readFileSync(fileOf("GAPK"), "utf8").includes(DELETED), "the file still names the deleted profile once the host listens");
    assert.equal(h.out.split("profiles: redacted a deleted profile from room GAPK.json").length, 2);
  };
});

check("14 a finished game that does not count says so", () => {
  const results = [true, false].map((eligible, i) => {
    const code = ["GAPL", "GAPM"][i];
    const g = over(game(NAMES.slice(0, 3)));
    const seats = seatsOf(g, code);
    const roster = rosterOf(seats, { eligible });
    roster.players[0].profileId = PLAYER;
    seed(code, g, { seats, roster });
    return { code, eligible };
  });
  return async (h) => {
    for (const { code, eligible } of results) {
      const [a] = await sit(h, code, [0]);
      assert.equal(a.state.result?.tracked, eligible, `a game that ${eligible ? "counts" : "does not count"}`);
    }
  };
});

check("15 the buttons match the pieces left and the part of the turn", () => {
  const rich = Object.fromEntries(RESOURCES.map((r) => [r, 5]));
  const tables = { GAPN: (g) => g, GAPP: (g) => Object.assign(g.players[0], { pathsLeft: 1, outpostsLeft: 1, strongholdsLeft: 1 }), GAPQ: (g) => Object.assign(g.players[0], { pathsLeft: 0, outpostsLeft: 0, strongholdsLeft: 0 }), GAPR: (g) => (g.phase = "roll") };
  const board = game(NAMES.slice(0, 3)); // one island for all four, since a deal is not the same twice
  for (const [code, change] of Object.entries(tables)) {
    const g = structuredClone(board);
    hand(g, 0, rich);
    Object.assign(g.players[0].hidden, { knight: 1, road: 1, plenty: 1, monopoly: 1 });
    change(g);
    seed(code, g);
  }
  return async (h) => {
    const legal = {};
    for (const code of Object.keys(tables)) legal[code] = (await sit(h, code, [0]))[0].state.legal;
    const plays = (code) => legal[code].actions.filter((x) => x.startsWith("play:"));
    assert.ok(legal.GAPN.path.length > 0 && legal.GAPN.stronghold.length > 0, "a player with pieces and goods can build");
    assert.deepEqual([legal.GAPP.path, legal.GAPP.stronghold], [legal.GAPN.path, legal.GAPN.stronghold], "the last piece of each kind can be built");
    assert.deepEqual([legal.GAPQ.path, legal.GAPQ.outpost, legal.GAPQ.stronghold], [[], [], []], "with none left, nothing to build");
    assert.deepEqual(plays("GAPN"), ["play:knight", "play:road", "play:plenty", "play:monopoly"], "every fortune in the main part");
    assert.deepEqual(plays("GAPR"), ["play:knight"], "only the knight before the roll");
  };
});

// Every table is seeded by now. The checks share the host and never each other's table, so they run together, after
// check 4: it counts the host's open connections.
const began = Date.now();
const h = await start();
const failed = [];
const tryIt = async ({ name, run }) => {
  try {
    await run(h);
    console.log(`ok ${name}`);
  } catch (err) {
    failed.push(name);
    console.log(`FAIL ${name}: ${err.message}`);
  }
};
await tryIt(checks.find((c) => c.name.startsWith("4 ")));
await Promise.all(checks.filter((c) => !c.name.startsWith("4 ")).map(tryIt));
if (failed.length) {
  console.log(`${failed.length} of ${checks.length} checks failed`);
  process.exit(1);
}
console.log(`HOST GAPS PROOF PASSED: ${checks.length} checks in ${Date.now() - began} ms`);
process.exit(0);
