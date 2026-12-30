// #2346: every way a table ends gives back its slot and its room file. A table leaves the host only through dropRoom
// (server/host.mjs), which deletes it from `rooms` and removes ROOMS_DIR/<code>.json. One real host with ROOM_MAX=2 and
// short holds runs each path 3 times. Every run opens 2 tables from fresh sockets, so a slot a closed table kept shows as
// "The host is full."; after the hold, ROOMS_DIR must hold no file for any closed table. Paths 1, 4 and 5 run again across
// a SIGTERM and restart on the same ROOMS_DIR: a restored room still goes away.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

const ROOM_MAX = 2;
const RUNS = 3;
const LOBBY_HOLD_MS = 300;
const RESTORED_LOBBY_HOLD_MS = 5_000;
const GRACE_MS = 150;
const HOLD_MS = 600;
const RESTORED_HOLD_MS = 5_000;
const TURN_MS = 10;
const t0 = Date.now();

const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-lifecycle-rooms-"));
const OTHER_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-lifecycle-other-"));
let host = null;
const sockets = [];
process.on("exit", () => {
  host?.kill("SIGKILL");
  for (const c of sockets) c.ws.terminate();
  rmSync(ROOMS_DIR, { recursive: true, force: true });
  rmSync(OTHER_DIR, { recursive: true, force: true });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
function fail(why) {
  console.log(`room-lifecycle-prove: FAIL ${why}`);
  process.exit(1);
}
setTimeout(() => fail("the proof ran past 90 s"), 90_000).unref();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) fail(`waited ${ms} ms for ${what}`);
    await sleep(10);
  }
}

let port = 0;
let bootOut = "";
async function boot(lobbyHoldMs = LOBBY_HOLD_MS, holdMs = HOLD_MS) {
  bootOut = "";
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: {
      ...process.env,
      PORT: "0",
      ROOMS_DIR,
      RESULTS_DIR: path.join(OTHER_DIR, "results"),
      PROFILES_DIR: path.join(OTHER_DIR, "profiles"),
      ROOM_MAX: String(ROOM_MAX),
      OPEN_CAP: "100000",
      SAVE_MS: "20",
      ACT_CAP: "1000",
      ACT_RATE: "1000",
      LOBBY_HOLD_MS: String(lobbyHoldMs),
      GRACE_MS: String(GRACE_MS),
      HOLD_MS: String(holdMs),
      TURN_MS: String(TURN_MS),
      TURN_TOTAL_MS: String(6 * TURN_MS),
      BOT_ANSWER_MS: "1",
      PEOPLE_FIRST_MS: "0",
    },
  });
  host.stderr.on("data", (d) => process.stderr.write(d));
  port = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => {
      bootOut += d;
      const m = bootOut.match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    host.once("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
}
async function restart(lobbyHoldMs, holdMs) {
  const h = host;
  h.removeAllListeners("exit");
  const gone = new Promise((r) => h.once("exit", r));
  h.kill("SIGTERM");
  await gone;
  for (const c of sockets.splice(0)) c.ws.terminate();
  await boot(lobbyHoldMs, holdMs);
}

function client() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const c = { ws, inbox: [], seats: null, state: null, closed: false };
  sockets.push(c);
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === "seats") c.seats = msg.seats;
    if (msg.type === "state") c.state = msg;
    c.inbox.push(msg);
    // Ember says No to every table ask, so a bot's offer closes at once instead of waiting out its window. An ask can
    // land before the state that stamps it, so the No goes again with each newer state until the ask is closed.
    // A watcher has no seat and never answers (#2410): the host refuses any action from it with "Watching only.".
    if (msg.type === "tradeOffer" && !c.watching && msg.from !== c.state?.you) c.offer = msg.tradeId;
    if ((msg.type === "tradeClosed" && msg.tradeId === c.offer) || (msg.type === "error" && msg.message === "Offer is gone.")) c.offer = null;
    if (c.offer && (msg.type === "tradeOffer" || msg.type === "state")) c.send({ type: "tradeAnswer", tradeId: c.offer, yes: false });
  });
  ws.on("close", () => (c.closed = true));
  ws.on("error", () => {});
  c.send = (msg) => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: crypto.randomUUID(), ...msg }));
  c.open = new Promise((res) => ws.on("open", res));
  return c;
}
// A hello, then its welcome; an error instead is the proof's failure, with the host's own words.
async function hello(c, msg, what) {
  await c.open;
  c.watching = msg.watch === true;
  c.send({ type: "hello", ...msg });
  await until(() => c.inbox.some((m) => m.type === "welcome" || m.type === "error"), `${what}: a welcome`);
  const err = c.inbox.find((m) => m.type === "error");
  if (err) fail(`${what}: "${err.message}"`);
  return c.inbox.find((m) => m.type === "welcome");
}

const fileOf = (code) => path.join(ROOMS_DIR, `${code}.json`);
const leftFor = (codes) => readdirSync(ROOMS_DIR).filter((n) => codes.some((code) => n.startsWith(`${code}.`)));

// A fresh socket opens a lobby: Ember, alone, the host. The file must be on disk before the path runs.
async function lobby(label) {
  const c = client();
  const w = await hello(c, { name: "Ember" }, `${label} opens a table`);
  await until(() => existsSync(fileOf(w.code)), `${label}: the room file of ${w.code}`);
  return { code: w.code, secret: w.secret, seats: [c] };
}
// A lobby with Ember and two practice bots, started. The bots play their own turns; TURN_MS plays Ember's.
async function game(label) {
  const t = await lobby(label);
  const [ember] = t.seats;
  ember.send({ type: "addBot" });
  ember.send({ type: "addBot" });
  await until(() => ember.seats?.length === 3, `${label}: two bots`);
  ember.send({ type: "ready", value: true });
  await until(() => ember.seats.every((s) => s.ready), `${label}: every seat ready`);
  ember.send({ type: "start" });
  await until(() => ember.state?.game, `${label}: the game to start`, 8000);
  return t;
}
const won = (c) => c.state?.game?.phase === "over";
const drop = (c) => c.ws.terminate();
function leave(c) {
  c.send({ type: "leave" });
  c.ws.close();
}

// After the path: every closed table's file is gone within the hold (plus slack), and nothing else is left behind.
async function closed(codes, holdMs, label) {
  const end = Date.now() + holdMs + 3000;
  while (leftFor(codes).length) {
    if (Date.now() > end) fail(`${label}: after the hold, ROOMS_DIR still holds ${leftFor(codes).join(", ")}`);
    await sleep(10);
  }
}

const paths = [
  {
    name: "1 lobby, the only seat leaves",
    hold: 0,
    async run(label) {
      const ts = [await lobby(`${label} table 1`), await lobby(`${label} table 2`)];
      for (const t of ts) leave(t.seats[0]);
      return ts;
    },
  },
  {
    name: "2 lobby, the only socket drops",
    hold: LOBBY_HOLD_MS,
    async run(label) {
      const ts = [await lobby(`${label} table 1`), await lobby(`${label} table 2`)];
      for (const t of ts) drop(t.seats[0]);
      return ts;
    },
  },
  {
    name: "3 lobby of two, the host drops and the guest leaves",
    hold: LOBBY_HOLD_MS,
    async run(label) {
      const ts = [await lobby(`${label} table 1`), await lobby(`${label} table 2`)];
      for (const t of ts) {
        const tide = client();
        await hello(tide, { code: t.code, name: "Tide" }, `${label} Tide sits at ${t.code}`);
        t.seats.push(tide);
      }
      for (const t of ts) {
        drop(t.seats[0]);
        await until(() => t.seats[1].seats?.some((s) => s.name === "Ember" && s.away), `${label}: Ember held at ${t.code}`);
        leave(t.seats[1]);
      }
      return ts;
    },
  },
  {
    name: "4 game, every seat drops",
    hold: HOLD_MS,
    async run(label) {
      const ts = [await game(`${label} table 1`), await game(`${label} table 2`)];
      for (const t of ts) drop(t.seats[0]);
      return ts;
    },
  },
  {
    name: "5 game played to the win, every seat leaves",
    hold: HOLD_MS,
    async run(label) {
      const ts = [await game(`${label} table 1`), await game(`${label} table 2`)];
      for (const t of ts) await until(() => won(t.seats[0]), `${label}: the win at ${t.code}`, 40_000);
      for (const t of ts) leave(t.seats[0]);
      return ts;
    },
  },
  {
    name: "6 game with a watcher, every seat drops",
    hold: HOLD_MS,
    async run(label) {
      const ts = [await game(`${label} table 1`), await game(`${label} table 2`)];
      for (const t of ts) {
        t.watcher = client();
        await hello(t.watcher, { code: t.code, watch: true }, `${label} a watcher at ${t.code}`);
        // A bot's trade offer reaches watchers too, but only now and then inside this window. Hand the watcher one on
        // every run, so a watcher that answers it is always refused "Watching only." and fails below (#2410).
        t.watcher.ws.emit("message", Buffer.from(JSON.stringify({ type: "tradeOffer", tradeId: "proof-offer", from: t.seats[0].state?.you ?? "p0" })));
      }
      for (const t of ts) drop(t.seats[0]);
      return ts;
    },
    async after(ts, label) {
      for (const t of ts) {
        const took = (m) => m.type === "log" && m.text === "Ember is played by the bot until they return.";
        await until(() => t.watcher.inbox.some(took), `${label}: the bot takes Ember's seat at ${t.code} after GRACE_MS`, 3000);
        await until(() => t.watcher.closed, `${label}: the watcher at ${t.code} closed`, 3000);
        const last = t.watcher.inbox.filter((m) => m.type === "error").at(-1);
        if (last?.message !== "The table closed.") fail(`${label}: the watcher at ${t.code} was closed without "The table closed." (got ${JSON.stringify(last?.message)})`);
        // The watcher sent nothing after its hello, so the host had nothing to refuse (#2410).
        const errors = t.watcher.inbox.filter((m) => m.type === "error").map((m) => m.message);
        if (errors.length !== 1) fail(`${label}: the watcher at ${t.code} was refused ${JSON.stringify(errors.slice(0, -1))} before the table closed`);
      }
      return "the bot took over and the watcher stayed until \"The table closed.\"";
    },
  },
];

// Across a restart: the tables are set up, the host takes SIGTERM and comes back on the same ROOMS_DIR, then the path ends.
const restarted = [
  {
    name: "7.1 restart, lobby, the only seat leaves",
    hold: 0,
    async run(label) {
      const ts = [await lobby(`${label} table 1`), await lobby(`${label} table 2`)];
      // Give both restored seats time to reconnect. The file check still uses the zero-hold deadline.
      await restart(RESTORED_LOBBY_HOLD_MS);
      restoredBoth(ts, label);
      for (const t of ts) {
        const c = client();
        await hello(c, { code: t.code, secret: t.secret }, `${label} Ember back at ${t.code}`);
        t.seats = [c];
        leave(c);
      }
      return ts;
    },
  },
  {
    name: "7.4 restart, game, every seat drops",
    hold: HOLD_MS,
    async run(label) {
      const ts = [await game(`${label} table 1`), await game(`${label} table 2`)];
      await until(() => ts.every((t) => existsSync(fileOf(t.code))), `${label}: the started games saved`);
      await restart();
      restoredBoth(ts, label);
      return ts;
    },
  },
  {
    name: "7.5 restart, game played to the win, every seat leaves",
    hold: RESTORED_HOLD_MS,
    async run(label) {
      const ts = [await game(`${label} table 1`), await game(`${label} table 2`)];
      for (const t of ts) await until(() => won(t.seats[0]), `${label}: the win at ${t.code}`, 40_000);
      // Give both restored seats time to reconnect. In a game, Leave is held like a drop (leaveOnPurpose in server/host.mjs), so closed() waits out RESTORED_HOLD_MS.
      await restart(LOBBY_HOLD_MS, RESTORED_HOLD_MS);
      restoredBoth(ts, label);
      for (const t of ts) {
        const c = client();
        await hello(c, { code: t.code, secret: t.secret }, `${label} Ember back at ${t.code}`);
        await until(() => won(c), `${label}: the finished game at ${t.code} after the restart`);
        t.seats = [c];
        leave(c);
      }
      return ts;
    },
  },
];
function restoredBoth(ts, label) {
  const line = bootOut.match(/restored (\d+) room\(s\): ([A-Z0-9 ]+)/);
  const got = line ? line[2].trim().split(" ").sort() : [];
  const want = ts.map((t) => t.code).sort();
  if (got.join() !== want.join()) fail(`${label}: the restart restored ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
}

async function prove(p) {
  const t = Date.now();
  let note = "";
  for (let run = 1; run <= RUNS; run++) {
    const label = `path ${p.name}, run ${run}`;
    const ts = await p.run(label);
    if (p.after) note = await p.after(ts, label);
    await closed(ts.map((x) => x.code), p.hold, label);
  }
  console.log(`path ${p.name}: ${RUNS} runs, ${RUNS * ROOM_MAX} tables opened at ROOM_MAX ${ROOM_MAX}, every slot and room file given back${note ? `, ${note}` : ""} (${Date.now() - t} ms)`);
}

await boot();
for (const p of [...paths, ...restarted]) await prove(p);
// The slots the last run gave back: two more tables open, and leave nothing.
{
  const ts = [await lobby("last check table 1"), await lobby("last check table 2")];
  for (const t of ts) leave(t.seats[0]);
  await closed(ts.map((x) => x.code), 0, "last check");
}
// Paths 1 and 7.1 close the socket straight after Leave, and a closed socket frees the lobby by itself after
// LOBBY_HOLD_MS. So here the socket stays open: only the Leave message can end these two tables, before a restart and
// after one. A third table then opens at ROOM_MAX 2 only if their slots came back.
{
  const ts = [await lobby("leave, socket open, table 1"), await lobby("leave, socket open, table 2")];
  for (const t of ts) t.seats[0].send({ type: "leave" });
  await closed(ts.map((x) => x.code), 0, "leave with the socket kept open");
  if (ts.some((t) => t.seats[0].closed)) fail("leave with the socket kept open: a socket closed, so the hold could have ended the table");
  const back = [await lobby("leave, socket open, restart, table 1"), await lobby("leave, socket open, restart, table 2")];
  // Give both restored seats time to reconnect. The file check still uses the zero-hold deadline (3 s < 5 s).
  await restart(RESTORED_LOBBY_HOLD_MS);
  restoredBoth(back, "leave, socket open, restart");
  for (const t of back) {
    const c = client();
    await hello(c, { code: t.code, secret: t.secret }, `leave, socket open, restart: Ember back at ${t.code}`);
    t.seats = [c];
    c.send({ type: "leave" });
  }
  await closed(back.map((x) => x.code), 0, "leave with the socket kept open, after a restart");
  if (back.some((t) => t.seats[0].closed)) fail("leave with the socket kept open, after a restart: a socket closed, so the hold could have ended the table");
  const again = [await lobby("after the open-socket leaves, table 1"), await lobby("after the open-socket leaves, table 2")];
  for (const t of again) leave(t.seats[0]);
  await closed(again.map((x) => x.code), 0, "after the open-socket leaves");
  console.log("leave with the socket kept open: 4 tables, 2 of them across a restart, every slot and room file given back by the Leave alone");
}
const stray = readdirSync(ROOMS_DIR);
if (stray.length) fail(`ROOMS_DIR still holds ${stray.join(", ")}`);
console.log(`room-lifecycle-prove: ok (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(0);
