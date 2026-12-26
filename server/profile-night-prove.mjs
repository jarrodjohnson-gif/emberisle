// #3058. Whole random games with signed-in players, on a host that is killed near and just after each win.
// Two people driven by chooseBotAction and the host's own bots play a game to the end, then a rematch. Each win must be
// counted once: whatever the crash did, the store holds exactly the games that finished.
// Each game the host dies at least twice, always with SIGKILL, and restarts on the same folders:
//  - at a random moment in the last moves (someone is within two points of the target);
//  - at the win: at one of the six commit points (RESULT_FAULT), each game taking the next one, or at a random moment
//    after the winning move is sent;
//  - at a random moment just after the people have seen the final board.
// After each game the proof's own ledger of finished games must match the store: receipts, result rows, every profile's
// games, wins, streak and history, what its owner reads over a socket and what the win screen shows. A seat the bot played
// for is marked helped, a guest counts for nobody, and no pending result is left.
// By night, in turn: one person is a guest (one night in four), or a profile is deleted between the two games with the
// local admin command (one night in four). By game, in turn: nobody leaves, someone leaves and comes back, or someone
// leaves and the bot finishes for them.
// --seed N repeats the choices and the crash delays, --long runs 100 nights. Host dice, boards and timing vary, so a seed
// repeats the plan of a night and not its moves. game-night-prove compares the boards and hands; this one does not.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import "../src/lib/game/expanded.ts"; // registers the five and six seat rules for applyAction
import { mulberry32 } from "../src/lib/game/random.ts";
import { applyAction, totalVP } from "../src/lib/game/rules.ts";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { toIntent } from "../src/lib/net/table.ts";
import { DELETED_NAME } from "./profiles.mjs";

const long = process.argv.includes("--long");
const index = process.argv.indexOf("--seed");
const seed = index < 0 ? 3058 : Number(process.argv[index + 1]);
assert(Number.isSafeInteger(seed), "--seed needs an integer");
const TARGET = 7;
// How long a dropped seat waits before the bot takes it, counted from the drop or from the host's start.
const GRACE = 2000;
const WAIT = 10_000;
const GAMES = 2;
// Where the host dies at a win. null is a random moment after the winning move is sent.
const POINTS = ["room-before", "room-after", "journal-before", null, "journal-after", "receipt-before", "receipt-after", null];
const CRASH = Symbol("the host was killed");
const totals = { nights: 0, games: 0, moves: 0, faults: 0 };
const started = Date.now();
const active = new Map();
function cleanup(root) {
  active.get(root)?.kill("SIGKILL");
  active.delete(root);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
process.on("exit", () => { for (const root of active.keys()) cleanup(root); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const cwd = new URL(".", import.meta.url);
const TUNNEL = "isle-demo.trycloudflare.com";

// Test profiles in the store's own schema, written before a host runs (profile-results-prove's method). Nobody signs in
// here, so the PIN verifier is only well formed. A profile's own name is never the name typed at the table.
function seedStore(dir, people) {
  mkdirSync(dir, { recursive: true });
  const doc = { schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: {}, devices: {}, unknownLogins: {} };
  const now = Date.now();
  for (const p of people) {
    p.id = randomUUID();
    p.display = `P${randomBytes(5).toString("hex")}`;
    p.login = `l${randomBytes(5).toString("hex")}`;
    p.token = randomBytes(32).toString("base64url");
    doc.profiles[p.id] = {
      id: p.id, displayName: p.display, login: p.login, color: PLAYER_COLORS[1], backupColor: PLAYER_COLORS[0], catchphrase: "", winSongId: null, mediaKey: null, createdAt: now, updatedAt: now,
      pin: { alg: "scrypt", N: 16384, r: 8, p: 1, salt: randomBytes(16).toString("base64"), hash: randomBytes(32).toString("base64") },
      guard: { times: [], pending: {}, lifetime: 0 },
    };
    doc.logins[p.login] = p.id;
    doc.devices[createHash("sha256").update(p.token).digest("hex")] = { profileId: p.id, createdAt: now, expiresAt: now + 24 * 60 * 60 * 1000 };
  }
  writeFileSync(path.join(dir, "profiles.json"), JSON.stringify(doc));
}

async function night(n) {
  const rand = mulberry32(seed + n);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const size = 3 + n % 4;
  const root = mkdtempSync(path.join(tmpdir(), "ember-profile-night-"));
  const dirs = { rooms: path.join(root, "rooms"), profiles: path.join(root, "profiles"), results: path.join(root, "pending") };
  // Typed names: unique words, so a file that holds one can be found.
  const people = ["Ash", "Bay"].map((name) => ({ name: `${name}${randomBytes(3).toString("hex")}`, id: null }));
  const guest = n % 4 === 1 ? people[Math.floor(n / 4) % 2] : null;
  const doomed = n % 4 === 0 ? people[Math.floor(n / 4) % 2] : null;
  const ledger = [];
  const trace = [];
  let host, port, code, error, dead, timer, fault, away, told, serial = 0, ip = 0, stderr = "";
  const here = () => people.filter((p) => p !== away);
  const note = (kind, detail = "") => {
    const g = people[0].c?.state?.game;
    trace.push(`${trace.length + 1}. ${kind}${detail && ` ${detail}`} game=${ledger.length + 1} seq=${g?.seq} phase=${g?.phase}`);
    totals[kind] = (totals[kind] ?? 0) + 1;
  };

  // Every wait goes through here, so a kill planned for a random moment surfaces as CRASH wherever the proof is.
  async function until(test, label) {
    for (const end = Date.now() + WAIT; ; await sleep(1)) {
      if (error) throw error;
      if (dead) throw dead === "SIGKILL" && (timer || fault) ? CRASH : Error(`the host died by itself (${dead}): ${stderr}`);
      if (test()) return;
      if (Date.now() >= end) throw Error(`timeout: ${label} ${stderr}`);
    }
  }
  async function start(point = null) {
    clearTimeout(timer);
    timer = port = dead = null;
    fault = point;
    host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
      cwd,
      env: { ...process.env, PORT: "0", ROOMS_DIR: dirs.rooms, PROFILES_DIR: dirs.profiles, RESULTS_DIR: dirs.results, PROFILES_DEV: "",
        RESULT_FAULT: point ? `${point}:exit` : "", ACT_CAP: "100000", ACT_RATE: "100000", TURN_MS: "60000", SAVE_MS: "6",
        GRACE_MS: String(GRACE), HOLD_MS: "60000", BOT_ANSWER_MS: "5", OFFER_MS: "30", PEOPLE_FIRST_MS: "5000" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    active.set(root, host);
    let out = "";
    host.stderr.on("data", (d) => { stderr += d; });
    host.stdout.on("data", (d) => { port ??= Number((out += d).match(/listening (\d+)/)?.[1]) || null; });
    host.on("error", (e) => { error = e; });
    host.on("exit", (exit, signal) => { dead = signal ?? `exit ${exit}`; });
    await until(() => port, "host listening");
  }
  const kill = (ms) => {
    const victim = host;
    timer = setTimeout(() => victim.kill("SIGKILL"), ms);
  };
  const died = () => until(() => false, "the planned crash").catch((e) => { if (e !== CRASH) throw e; });

  // A socket as the tunnel relays it, which is the only way the host takes a profile credential. Each has its own address.
  async function socket(onMessage) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { origin: `https://${TUNNEL}`, host: TUNNEL, "cf-connecting-ip": `10.8.${ip >> 8}.${ip++ & 255}`, "x-forwarded-proto": "https" } });
    ws.on("message", (raw) => onMessage(JSON.parse(raw)));
    await once(ws, "open");
    ws.on("error", () => {});
    return ws;
  }
  async function connect(p) {
    const c = {};
    const secret = p.secret;
    c.ws = await socket((m) => {
      if (m.type === "error") error ??= Error(`${p.name}: ${m.message}`);
      if (m.type === "welcome") c.welcome = m;
      if (m.type === "seats") c.seats = m.seats;
      if (m.type === "state") {
        c.state = m;
        // A final board may only go out once the win would survive a crash.
        if (m.game.phase === "over") told = m.game.winner;
      }
    });
    c.send = (m) => c.ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: String(++serial), ...m }));
    c.send({ type: "hello", name: p.name, proto: PROTO, caps: ["expanded", "counter"], code, ...(secret ? { secret } : { ...(size > 4 && !code ? { variant: "expanded" } : {}), ...(p.id ? { credential: p.token } : {}) }) });
    await until(() => c.welcome && (!secret || c.state), "welcome and view");
    if (secret) assert.equal(c.welcome.secret, secret, "rejoin secret");
    p.c = c;
    p.secret = c.welcome.secret;
    p.seat = c.welcome.you;
  }
  // Brings the host and the people back. Returns those who may have been away long enough for the bot to step in.
  async function restart(point) {
    const began = performance.now();
    await start(point);
    await Promise.all(here().map(connect));
    if (performance.now() - began < GRACE) return [];
    note("slowStart");
    return here();
  }

  const roomFile = () => path.join(dirs.rooms, `${code}.json`);
  const store = () => readJson(path.join(dirs.profiles, "profiles.json"));
  const files = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)) : []);
  // The saved room, once it matches what the people see and it is a person's move or the end.
  async function settled() {
    let room;
    await until(() => {
      const g = here()[0].c.state?.game;
      if (!g || !here().every((p) => p.c.state?.game.seq === g.seq && p.c.state.game.phase === g.phase)) return false;
      if (!["over", "discard"].includes(g.phase) && g.players.find((p) => p.id === g.current).kind === "bot") return false;
      room = readJson(roomFile());
      return room.game?.seq === g.seq && room.game.phase === g.phase && room.game.players.every((p, i) => p.kind === g.players[i].kind);
    }, "people and save to settle");
    return room;
  }
  const pidOf = (room, p) => room.seats.find((s) => s.id === p.seat).pid;

  // Plays from wherever the table is until its people see the end. Throws CRASH when the host dies on the way.
  async function play(plan) {
    for (let step = 0; step < 3000; step++) {
      const room = await settled();
      const g = room.game;
      assert.equal(room.roster?.gameId, plan.gameId, "the table went back to another game");
      if (told) assert(g.phase === "over" && g.winner === told, "a win the people saw was lost");
      if (g.phase === "over") return room;
      const lead = Math.max(...g.players.map((p) => totalVP(g, p.id)));
      if (plan.leaver && g.phase === "main" && plan.moves >= plan.leaveAt) {
        const p = plan.leaver;
        plan.leaver = null;
        note("leave", p.name);
        const pid = pidOf(room, p);
        away = p;
        p.c.ws.close();
        await until(() => readJson(roomFile()).game.players.find((x) => x.id === pid).kind === "bot", "bot takeover on disk");
        plan.helped.add(p);
        if (plan.returns) {
          note("return", p.name);
          await connect(p);
          away = null;
        }
        continue;
      }
      const actor = here().find((p) => (g.phase === "discard" ? g.discardNeeded[p.c.state.you] : p.c.state.you === g.current));
      // A discard waits only for the bot's own seats.
      if (!actor) {
        await until(() => here()[0].c.state.game.seq > g.seq, `a bot's ${g.phase}`);
        continue;
      }
      const you = actor.c.state.you;
      const action = chooseBotAction(g, you);
      assert(action, `no action in ${g.phase}`);
      if (!timer && plan.lastMoves && lead >= TARGET - 2 && rand() < 0.4) {
        plan.lastMoves--;
        const ms = Math.floor(rand() * 40);
        note("lastMoves", `${ms} ms`);
        kill(ms);
      } else if (!timer && plan.timedWin && applyAction(g, you, action).state?.phase === "over") {
        plan.timedWin = false;
        const ms = Math.floor(rand() * 15);
        note("win", `${ms} ms after ${action.type}`);
        kill(ms);
      }
      actor.c.send(toIntent(action));
      await until(() => actor.c.state.game.seq > g.seq, `${you} ${action.type}`);
      totals.moves++;
      plan.moves++;
    }
    throw Error("game did not finish");
  }
  async function playThrough(plan) {
    while (true) {
      try {
        const room = await play(plan);
        // The point fires at the win or while it is recorded, so the host is about to die if it has not yet.
        if (fault) await until(() => false, `the crash at ${fault}`);
        return room;
      } catch (e) {
        if (e !== CRASH) throw e;
        if (fault && !timer) {
          note("win", fault);
          plan.point = null;
        }
        // The random kill came at the win, before the point did. The replay at boot must not stop there again.
        if (readJson(roomFile()).game.phase === "over") plan.point = null;
        for (const p of await restart(plan.point)) plan.unsure.add(p);
      }
    }
  }

  // The store against the ledger: every finished game once, and nothing else.
  async function check() {
    const last = ledger.at(-1);
    await until(() => store().receipts?.[last.gameId] && !files(dirs.results).some((f) => f.endsWith(".json")), "the result in the store and no pending file");
    const s = store();
    assert.deepEqual(Object.keys(s.receipts).sort(), ledger.map((g) => g.gameId).sort(), "one receipt for each finished game");
    assert.deepEqual(Object.keys(s.results).sort(), ledger.map((g) => g.gameId).sort(), "one result for each finished game");
    for (const g of ledger) {
      const rows = s.results[g.gameId].players;
      const want = g.rows.map(({ who, ...row }) => ({ ...row, assisted: row.assisted ?? rows.find((r) => r.name === row.name)?.assisted, profileId: who?.gone ? null : (who?.id ?? null), name: who?.gone ? DELETED_NAME : row.name }));
      const byName = (a, b) => (a.name < b.name ? -1 : 1);
      assert.deepEqual(rows.map(({ profileId, name, kind, points, won, assisted }) => ({ profileId, name, kind, points, won, assisted })).sort(byName), want.sort(byName), "result rows");
    }
    const signedIn = people.filter((p) => p.id && !p.gone);
    assert.deepEqual(Object.keys(s.records).sort(), signedIn.map((p) => p.id).sort(), "a record for each profile and no one else");
    const { result } = people[0].c.state;
    assert.equal(result.tracked, true);
    const shown = {};
    for (const p of signedIn) {
      const mine = ledger.map((g) => g.rows.find((r) => r.who === p).won);
      const games = mine.length;
      const wins = mine.filter(Boolean).length;
      const streak = games - 1 - mine.lastIndexOf(false);
      const lastPlayed = s.results[last.gameId].endedAt;
      assert.deepEqual(s.records[p.id], { games, wins, losses: games - wins, streak, lastPlayed, history: ledger.map((g) => g.gameId) }, `${p.name}'s record`);
      let reply;
      const ws = await socket((m) => { reply = m; });
      ws.send(JSON.stringify({ type: "profileRecord", id: "record", credential: p.token }));
      await until(() => reply, "the owner's record");
      ws.close();
      assert.deepEqual([reply.record?.games, reply.record?.wins], [games, wins], "what the owner reads");
      shown[p.c.state.you] = wins;
    }
    assert.deepEqual(result.wins, shown, "wins on the win screen");
  }

  // The owner deletes a profile while the host is down, then starts the host again.
  async function remove(p) {
    note("delete", p.name);
    kill(0);
    await died();
    // The live host's own writes in flight (*.tmp) may be half written, or gone before they are read.
    const saved = () => [...files(dirs.rooms), ...files(`${dirs.rooms}.bak`), ...files(dirs.results)].filter((f) => !f.endsWith(".tmp"));
    for (const dir of [dirs.rooms, `${dirs.rooms}.bak`]) assert(files(dir).some((f) => readFileSync(f, "utf8").includes(p.id)), `nothing to redact in ${path.basename(dir)}`);
    const admin = spawn(process.execPath, ["--import", "./register.mjs", "profile-admin.mjs", "--delete", p.login], { cwd, env: { ...process.env, PROFILES_DIR: dirs.profiles }, stdio: ["pipe", "ignore", "inherit"] });
    admin.stdin.end(`${p.login}\n`);
    assert.deepEqual(await once(admin, "exit"), [0, null], "the admin command");
    p.gone = true;
    await restart(null);
    const s = store();
    assert(!s.profiles[p.id] && s.tombstones[p.id], "the profile is gone");
    for (const file of saved()) {
      const text = readFileSync(file, "utf8");
      const where = path.relative(root, file);
      for (const word of [p.id, p.display, p.login]) assert(!text.includes(word), `${where} still names the deleted profile`);
      // The name typed at the table stays on the live seat, board and log, because the game goes on, and still on the board
      // and log of the backups (#3072). It may be nowhere else, in the room or a backup.
      const room = JSON.parse(text);
      for (const x of room.game?.players ?? []) delete x.name;
      if (room.game) delete room.game.log;
      if (path.dirname(file) === dirs.rooms) for (const x of room.seats) delete x.name;
      assert(!JSON.stringify(room).includes(p.name), `${where} still holds the deleted player's typed name`);
    }
  }

  try {
    seedStore(dirs.profiles, people.filter((p) => p !== guest));
    const planFor = (g) => {
      const mode = (n + g) % 3;
      const point = POINTS[(n * GAMES + g) % POINTS.length];
      const signedIn = people.filter((p) => p.id && !p.gone && p !== doomed);
      return { point, timedWin: !point, lastMoves: 1 + Math.floor(rand() * 2), leaver: mode ? pick(signedIn) : null, returns: mode === 1, leaveAt: 5 + Math.floor(rand() * 15), helped: new Set(), unsure: new Set(), moves: 0 };
    };
    let plan = planFor(0);
    await start(plan.point);
    await connect(people[0]);
    const lead = people[0].c;
    code = lead.welcome.code;
    await connect(people[1]);
    lead.send({ type: "setVictoryTarget", value: TARGET });
    for (let i = 2; i < size; i++) lead.send({ type: "addBot" });
    await until(() => lead.seats?.length === size, "bots");
    for (const p of people) p.c.send({ type: "ready", value: true });
    await until(() => lead.seats.every((s) => s.ready), "ready");
    lead.send({ type: "start" });
    for (let g = 0; g < GAMES; g++) {
      if (g) {
        plan = planFor(g);
        // A new process, so that this game's crash point is armed.
        kill(0);
        await died();
        await restart(plan.point);
        note("rematch");
        people[0].c.send({ type: "again" });
      }
      await until(() => people.every((p) => p.c.state && p.c.state.game.phase !== "over"), "a new game");
      told = null;
      const first = await settled();
      plan.gameId = first.roster.gameId;
      assert(!ledger.some((x) => x.gameId === plan.gameId), "a new game has a new id");

      await playThrough(plan);
      // Once more, just after the win. Then the one who left comes back to the final board.
      const ms = Math.floor(rand() * 20);
      note("afterWin", `${ms} ms`);
      kill(ms);
      await died();
      away = null;
      await restart(null);
      const room = await settled();
      assert(room.game.phase === "over" && room.game.winner === told, "the win is still there after the crash");
      ledger.push({
        gameId: plan.gameId,
        rows: room.seats.map((seat) => {
          const who = people.find((p) => p.seat === seat.id) ?? null;
          // undefined: a restart took so long that the bot may have stepped in, so either answer is right.
          const assisted = plan.helped.has(who) || (plan.unsure.has(who) ? undefined : false);
          // A deleted player plays on as a guest, under the name on the seat.
          return { who: who?.gone ? null : who, name: seat.name, kind: who ? "human" : "bot", points: totalVP(room.game, seat.pid), won: seat.pid === told, assisted };
        }),
      });
      for (const p of people) assert.equal(p.c.state.you, pidOf(room, p), "seat after the crashes");
      await check();
      totals.games++;
      if (doomed && g === 0) {
        await remove(doomed);
        await check();
      }
    }
    assert(!/results?[: ]|roster|not tracked|binding|unsupported/.test(stderr), `the host reported a problem: ${stderr}`);
    totals.nights++;
  } catch (e) {
    totals.faults++;
    console.error(`--seed ${seed} night ${n + 1}, ${size} seats${guest ? ", a guest" : ""}${doomed ? ", a deletion" : ""}\n${trace.slice(-20).join("\n")}\n${e.stack ?? String(e)}`);
    throw e;
  } finally {
    clearTimeout(timer);
    cleanup(root);
  }
}

try {
  const nights = long ? 100 : 4;
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < nights) {
      await night(next++);
      if (long && totals.nights % 20 === 0) console.log(`completed ${totals.nights} nights`);
    }
  }));
} catch {
  process.exitCode = 1;
} finally {
  console.log(`seed ${seed} ${JSON.stringify(totals)} ${Date.now() - started} ms`);
  if (process.exitCode) process.exit(1);
}
