// #3200: three faults at an online table, on the real host with saved rooms, so every hand is known:
//   1a. Ember asks, Pine says No, Tide drops: once the bot has Tide's seat it says No for it and the offer closes.
//   1b. The same with a bot's Yes held for the people: the bot takes the trade as soon as Tide's seat is answered.
//   1c. Tide drops and is back inside the grace time: nobody answered for it, and its Yes goes through.
//   2a. A bot's Yes is held, then a monopoly takes the goods it needs: after the last person's No the table is told the
//       bot's No, and the offer closes.
//   2b. The same, let go by the people-first window while Tide is still thinking: the bot's No is told, the offer stays.
//   3.  The win is counted for the profiles, then a second tap with the old stamp is refused: the state sent with the
//       refusal has the same `result` and `outcome` as the one before it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction, shouldAcceptTrade } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { PLAYER_COLORS, RESOURCES } from "../src/lib/game/types.ts";

const GRACE_MS = 4000;
const BOT_ANSWER_MS = 100;
// On the first host the people-first window never ends, so only an answer lets a held Yes go. 2b's host ends it early.
const PEOPLE_FIRST_MS = 60_000;
const SHORT_PEOPLE_FIRST_MS = 2000;
const SONG = "isaac-win";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-table-faults-"));
const hosts = [];
process.on("exit", () => {
  for (const h of hosts) h.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

// A game past setup and into `main` for Ember (p0), with these hands; the bank holds the rest of the 19 of each.
function game(humans, bots, hands) {
  let g = createGame({ humans: humans.map((name) => ({ name })), bots, seed: 11 });
  while (g.phase !== "roll") {
    const next = applyAction(g, g.current, chooseBotAction(g, g.current));
    assert.ifError(next.error);
    g = next.state;
  }
  g.players.sort((a, b) => a.id.localeCompare(b.id));
  g.phase = "main";
  g.current = "p0";
  g.dice = [3, 4];
  g.deck = [];
  for (const p of g.players) {
    p.hidden = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
    p.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, ...hands[p.id] };
  }
  for (const r of RESOURCES) g.bank[r] = 19 - g.players.reduce((n, p) => n + p.resources[r], 0);
  return g;
}

function saveRoom(root, code, g, extra = () => ({})) {
  const seats = g.players
    .filter((p) => p.kind === "human")
    .map((p, i) => ({ id: `s${i}`, name: p.name, color: PLAYER_COLORS[i], ready: true, pid: p.id, secret: `${code}-${p.id}-secret` }));
  writeFileSync(path.join(root, "rooms", `${code}.json`), JSON.stringify({ code, host: "s0", next: seats.length, chat: [], chatSeq: 0, game: g, seats, botDeclined: {}, shape: 3, savedAt: Date.now(), ...extra(seats) }));
}

// A profile per name, as the store writes it. Returns their ids.
function saveProfiles(root, names) {
  const doc = { schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: {}, devices: {}, unknownLogins: {} };
  const now = Date.now();
  const ids = names.map((name) => {
    const id = randomUUID();
    const login = `${name.toLowerCase()}-${randomBytes(3).toString("hex")}`;
    doc.profiles[id] = {
      id, displayName: name, login, color: PLAYER_COLORS[1], backupColor: PLAYER_COLORS[0], catchphrase: "", winSongId: SONG, mediaKey: null, createdAt: now, updatedAt: now,
      pin: { alg: "scrypt", N: 16384, r: 8, p: 1, salt: randomBytes(16).toString("base64"), hash: randomBytes(32).toString("base64") },
      guard: { times: [], pending: {}, lifetime: 0 },
    };
    doc.logins[login] = id;
    doc.devices[createHash("sha256").update(randomBytes(32)).digest("hex")] = { profileId: id, createdAt: now, expiresAt: now + 86_400_000 };
    return id;
  });
  writeFileSync(path.join(root, "profiles", "profiles.json"), JSON.stringify(doc));
  return ids;
}

function makeRoot(name) {
  const root = path.join(dir, name);
  for (const d of ["rooms", "profiles", "results"]) mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

function startHost(root, peopleFirst) {
  const proc = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env, PORT: "0", ROOMS_DIR: path.join(root, "rooms"), PROFILES_DIR: path.join(root, "profiles"), RESULTS_DIR: path.join(root, "results"),
      ACT_RATE: "1000", ACT_CAP: "1000", SAVE_MS: "5", TURN_MS: "120000", HOLD_MS: "120000",
      GRACE_MS: String(GRACE_MS), BOT_ANSWER_MS: String(BOT_ANSWER_MS), PEOPLE_FIRST_MS: String(peopleFirst),
    },
  });
  hosts.push(proc);
  proc.stderr.on("data", (d) => process.stderr.write(d));
  return new Promise((resolve, reject) => {
    proc.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    proc.once("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
}

// `next(type, pred)` takes the first unread message of that type that `pred` holds for.
function client(port, code, pid) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const c = { ws, pid, inbox: [], state: null, waiters: new Set() };
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    m.at = Date.now();
    if (m.type === "state") c.state = m;
    c.inbox.push(m);
    for (const look of [...c.waiters]) look();
  });
  c.next = (type, pred = () => true, what = type, ms = GRACE_MS + 4000) =>
    new Promise((resolve, reject) => {
      const look = () => {
        const i = c.inbox.findIndex((m) => m.type === type && pred(m));
        if (i < 0) return false;
        clearTimeout(timer);
        c.waiters.delete(look);
        resolve(c.inbox.splice(i, 1)[0]);
        return true;
      };
      const timer = setTimeout(() => {
        if (look()) return;
        c.waiters.delete(look);
        reject(new Error(`${code} ${pid} waited ${ms} ms for ${what}`));
      }, ms);
      if (!look()) c.waiters.add(look);
    });
  c.has = (type) => c.inbox.some((m) => m.type === type);
  c.send = (m, stamp = c.state?.actionStamp) => ws.send(JSON.stringify({ ...stamp, cid: randomUUID(), ...m }));
  ws.on("open", () => c.send({ type: "hello", code, secret: `${code}-${pid}-secret` }));
  return c;
}

async function table(port, code, pids) {
  const cs = pids.map((pid) => client(port, code, pid));
  await Promise.all(cs.map((c) => c.next("state")));
  await Promise.all(cs.map((c) => c.next("seats", (m) => m.seats.every((s) => !s.away), "every seat back")));
  return cs;
}
async function ask(cs, { give, want }) {
  cs[0].send({ type: "tradeAsk", give, want });
  const [offer] = await Promise.all(cs.map((c) => c.next("tradeOffer")));
  return offer;
}
const answer = (c, offer, yes) => c.send({ type: "tradeAnswer", tradeId: offer.tradeId, yes });
const goods = (c, pid = c.pid) => c.state.game.players.find((p) => p.id === pid).resources;
async function dropped(cs, who) {
  const at = Date.now();
  cs[who].ws.close();
  await cs[0].next("seats", (m) => m.seats.some((s) => s.away), "the dropped seat");
  return at;
}
async function closed(c, offer, taker, what) {
  const m = await c.next("tradeClosed", (x) => x.tradeId === offer.tradeId, what);
  assert.equal(m.taker, taker, `${what}: taker`);
  return m;
}
// A round trip, so everything the host sent before it has arrived.
async function fence(c, text) {
  c.send({ type: "chat", text });
  await c.next("chat", (m) => m.text === text);
}

const people = { give: { wool: 1 }, want: { timber: 1 } };
const threePeople = () => game(["Ember", "Tide", "Pine"], 0, { p0: { wool: 1 }, p1: { timber: 1 }, p2: { clay: 1 } });
// The bot p2 saves for a stronghold and lacks one grain, so it takes this ask while it has the wool.
const helps = { give: { grain: 1 }, want: { wool: 1 } };
const withBot = (monopoly) => {
  const g = game(["Ember", "Tide"], 1, { p0: { grain: 1 }, p1: { clay: 1 }, p2: { grain: 2, ore: 2, wool: 2 } });
  if (monopoly) g.players[0].hidden.monopoly = 1;
  assert.ok(shouldAcceptTrade(g, "p2", { from: "p0", ...helps }), "the bot wants the ask");
  return g;
};

const main = makeRoot("main");
const quick = makeRoot("quick");
saveRoom(main, "FDRP", threePeople());
saveRoom(main, "FHLD", withBot(false));
saveRoom(main, "FBCK", threePeople());
saveRoom(main, "FPAY", withBot(true));
saveRoom(quick, "FTHK", withBot(true));
const ids = saveProfiles(main, ["Ember", "Tide"]);
// Tide holds ten hidden points, so Ember's pass ends the game with Tide the winner.
const won = threePeople();
won.players[1].hidden.vp = 10;
saveRoom(main, "FWIN", won, (seats) => {
  seats.forEach((s, i) => ids[i] && (s.profileId = ids[i]));
  return {
    roster: {
      v: 1, gameId: randomUUID(), startedAt: Date.now() - 60_000, policy: 1, eligible: true,
      players: seats.map((s) => ({ pid: s.pid, seat: s.id, profileId: s.profileId ?? null, name: s.name, color: s.color, kind: "human" })),
    },
    recoveryPids: [], assisted: [],
  };
});
const [port, quickPort] = await Promise.all([startHost(main, PEOPLE_FIRST_MS), startHost(quick, SHORT_PEOPLE_FIRST_MS)]);

const cases = {
  "1a": async () => {
    const cs = await table(port, "FDRP", ["p0", "p1", "p2"]);
    const offer = await ask(cs, people);
    answer(cs[2], offer, false);
    await cs[0].next("tradeDeclined", (m) => m.by === "p2");
    const at = await dropped(cs, 1);
    const no = await cs[0].next("tradeDeclined", (m) => m.by === "p1", "a No for the dropped seat");
    assert.ok(no.at - at >= GRACE_MS - 200, `the No came ${no.at - at} ms after the drop, inside the grace time`);
    await closed(cs[0], offer, undefined, "the offer closing with nobody left to answer");
    await closed(cs[2], offer, undefined, "the offer closing for Pine");
    return `the bot said No for Tide ${((no.at - at) / 1000).toFixed(1)} s after the drop and the offer closed`;
  },
  "1b": async () => {
    const cs = await table(port, "FHLD", ["p0", "p1"]);
    const offer = await ask(cs, helps);
    await dropped(cs, 1);
    await cs[0].next("tradeDeclined", (m) => m.by === "p1", "a No for the dropped seat");
    await closed(cs[0], offer, "p2", "the bot's held Yes");
    return "Tide's seat was answered and the bot's held Yes took the trade";
  },
  "1c": async () => {
    const cs = await table(port, "FBCK", ["p0", "p1", "p2"]);
    const offer = await ask(cs, people);
    answer(cs[2], offer, false);
    await cs[0].next("tradeDeclined", (m) => m.by === "p2");
    await dropped(cs, 1);
    await sleep(GRACE_MS / 4);
    const back = client(port, "FBCK", "p1");
    await back.next("state");
    assert.equal((await back.next("tradeOffer")).tradeId, offer.tradeId, "the offer is sent again");
    assert.ok(!cs[0].has("tradeDeclined") && !cs[0].has("tradeClosed"), "nobody answered for Tide inside the grace time");
    answer(back, offer, true);
    await closed(cs[0], offer, "p1", "Tide's Yes");
    await back.next("state", (m) => m.game.players.find((p) => p.id === "p1").resources.wool === 1, "Tide's wool");
    assert.equal(goods(back).timber, 0, "Tide gave the wood");
    return "Tide was back inside the grace time and its Yes moved the goods";
  },
  "2a": async () => {
    const cs = await table(port, "FPAY", ["p0", "p1"]);
    const offer = await ask(cs, helps);
    await sleep(10 * BOT_ANSWER_MS);
    cs[0].send({ type: "play", card: "monopoly", resource: "wool" });
    await cs[0].next("state", () => goods(cs[0]).wool === 2, "the monopoly");
    assert.ok(!cs[0].has("tradeDeclined") && !cs[0].has("tradeClosed"), "the bot's Yes was held, not given");
    answer(cs[1], offer, false);
    await cs[0].next("tradeDeclined", (m) => m.by === "p1");
    await cs[0].next("tradeDeclined", (m) => m.by === "p2", "the bot's No");
    await closed(cs[0], offer, undefined, "the offer closing after the last No");
    return "the bot could not pay its held Yes, so the table was told No and the offer closed";
  },
  "2b": async () => {
    const cs = await table(quickPort, "FTHK", ["p0", "p1"]);
    const offer = await ask(cs, helps);
    await sleep(10 * BOT_ANSWER_MS);
    cs[0].send({ type: "play", card: "monopoly", resource: "wool" });
    await cs[0].next("state", () => goods(cs[0]).wool === 2, "the monopoly");
    await cs[0].next("tradeDeclined", (m) => m.by === "p2", "the bot's No");
    await fence(cs[0], "still open?");
    assert.ok(!cs[0].has("tradeClosed"), "the offer stays open for Tide");
    answer(cs[1], offer, false);
    await closed(cs[0], offer, undefined, "the offer closing after Tide's No");
    return "the bot's No was told while Tide was still thinking, and Tide's No closed the offer";
  },
  3: async () => {
    const cs = await table(port, "FWIN", ["p0", "p1", "p2"]);
    const stale = cs[0].state.actionStamp;
    cs[0].send({ type: "pass" });
    const end = await cs[0].next("state", (m) => m.game.phase === "over" && m.result?.wins.p1 === 1, "the counted win");
    assert.deepEqual(end.result, { tracked: true, wins: { p0: 0, p1: 1 } });
    assert.equal(end.outcome.song, SONG);
    await fence(cs[0], "settled");
    cs[0].inbox = cs[0].inbox.filter((m) => m.type !== "state");
    cs[0].send({ type: "pass" }, stale);
    assert.equal((await cs[0].next("error")).message, "The table has updated. Please try again.");
    const again = await cs[0].next("state");
    assert.deepEqual({ result: again.result, outcome: again.outcome }, { result: end.result, outcome: end.outcome }, "the state sent with the refusal keeps the totals and the win song");
    return "a refused second tap after the win kept the profile totals and the win song";
  },
};
// Side by side: most of each case is waiting out the grace time.
let failed = 0;
const lines = await Promise.all(Object.entries(cases).map(async ([name, run]) => {
  try {
    return `ok ${name}: ${await run()}`;
  } catch (err) {
    failed++;
    return `FAIL ${name}: ${err.message}`;
  }
}));
for (const line of lines) console.log(line);
console.log(failed ? `table-faults-prove: ${failed} of ${lines.length} cases failed` : "table-faults-prove: ok");
process.exit(failed ? 1 : 0);
