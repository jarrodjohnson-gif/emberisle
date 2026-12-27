// #3043. Two people driven by chooseBotAction, one watcher and the remaining seats
// played by the real host. Play to a win, then play the rematch to a win too.
// --seed N repeats the shuffled interruptions and seat choices at human main
// phases. Host dice, boards, timing, legal moves and the seq of each interruption
// vary. --long runs 100 independent nights. No browser, profile or WAN simulation.
// At each settled boundary compare every socket with the saved room, including
// fog and private hands. Count pieces, goods and fortunes (including logged plays).
// Check replacement tabs, reconnects, grace takeover, chat, turn expiry and a
// trade across a drop. Crash during an open ask, right after a chat, and again
// right after a move (#3050). Half the crashes come at the acknowledgement: that
// last change may be lost, but the file must be whole and hold a state the table
// saw. The others come once SAVE_MS plus the write has passed: nothing may be lost.
// Offers are transient, unlike seats and their secrets.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { mulberry32 } from "../src/lib/game/random.ts";
import { RESOURCES } from "../src/lib/game/types.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { revealedFor } from "./fog.mjs";
import { viewFor, watchView } from "./views.mjs";

const long = process.argv.includes("--long");
const index = process.argv.indexOf("--seed");
const seed = index < 0 ? 3043 : Number(process.argv[index + 1]);
assert(Number.isSafeInteger(seed), "--seed needs an integer");
const TURN = 3500;
const SAVE = 6;
// A change is safe SAVE_MS plus the time of its write after the host accepts it. This is that time with
// room for a busy machine: the longest seen is 65 ms, with several long runs side by side (#3050).
const WRITE = 500;
const totals = { games: 0, moves: 0, faults: 0 };
const started = Date.now();
const active = new Map();
function cleanup(dir) {
  active.get(dir)?.kill("SIGKILL");
  active.delete(dir);
  for (const folder of [dir, dir + ".bak"]) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
}
process.on("exit", () => { for (const dir of active.keys()) cleanup(dir); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

function intent(a) {
  switch (a.type) {
    case "roll": return a;
    case "setupSettle":
    case "buildOutpost": return { type: "place", kind: "outpost", id: a.vertexId };
    case "buildStronghold": return { type: "place", kind: "stronghold", id: a.vertexId };
    case "setupRoad":
    case "buildPath": return { type: "place", kind: "path", id: a.edgeId };
    case "moveRobber": return { ...a, type: "rob" };
    case "discard": return { type: "discard", cards: a.resources };
    case "buyCard": return { type: "buy" };
    case "bankTrade": return { type: "tradeBank", give: a.give, take: a.want };
    case "endTurn": return { type: "pass" };
    default:
      assert(a.type.startsWith("play"), a.type);
      return { ...a, type: "play", card: a.type.slice(4).toLowerCase(), ids: a.edgeIds };
  }
}

function books(deal) {
  const kinds = { Wayfarer: "knight", Path: "road", Plenty: "plenty", Monopoly: "monopoly" };
  const played = {};
  let log = [];
  const count = (g, k) => g.deck.filter(x => x === k).length;
  const whole = n => { assert(Number.isInteger(n) && n >= 0, `invalid stock ${n}`); return n; };
  return g => {
    let overlap = Math.min(log.length, g.log.length);
    while (overlap && !log.slice(-overlap).every((line, i) => g.log[i] === line)) overlap--;
    for (const line of g.log.slice(overlap)) {
      const k = kinds[line.match(/ plays (Wayfarer|Path|Plenty|Monopoly) /)?.[1]];
      if (k) played[k] = (played[k] ?? 0) + 1;
    }
    log = g.log;
    const sum = f => g.players.reduce((n, p) => n + whole(f(p)), 0);
    for (const r of RESOURCES) assert.equal(whole(g.bank[r]) + sum(p => p.resources[r]), deal.bank[r], r);
    for (const k of Object.keys(deal.players[0].hidden))
      assert.equal(count(g, k) + sum(p => p.hidden[k]) + (played[k] ?? 0), count(deal, k), k);
    assert.equal(sum(p => p.knightsPlayed), played.knight ?? 0);
    for (const p of g.players) {
      assert.equal(whole(p.pathsLeft) + g.edges.filter(e => e.path === p.id).length, deal.players[0].pathsLeft);
      for (const kind of ["outpost", "stronghold"]) {
        const placed = g.vertices.filter(v => v.building?.playerId === p.id && v.building.kind === kind);
        assert.equal(whole(p[kind + "sLeft"]) + placed.length, deal.players[0][kind + "sLeft"]);
      }
    }
  };
}

async function night(n) {
  const rand = mulberry32(seed + n);
  // Whether this night's chat crash waits out the write. Its move crash does the opposite.
  const lateChat = n % 4 < 2;
  const size = 3 + n % 4;
  const fog = n % 2 ? "on" : "off";
  const dir = mkdtempSync(path.join(tmpdir(), "ember-night-"));
  const trace = [];
  let host, port, code, error, serial = 0, stderr = "";
  const peers = [];
  const game = () => peers[0]?.state?.game;
  const note = kind => {
    trace.push(`${trace.length + 1}. ${kind} seq=${game()?.seq}`);
    totals[kind] = (totals[kind] ?? 0) + 1;
  };
  async function until(test, label, ms = TURN + 500) {
    const end = Date.now() + ms;
    while (true) {
      if (error) throw error;
      if (test()) return;
      if (Date.now() >= end) throw Error(`timeout: ${label}, seq=${game()?.seq} ${game()?.phase} ${stderr}`);
      await sleep(1);
    }
  }
  async function start() {
    port = null;
    host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
      cwd: new URL(".", import.meta.url),
      env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: path.join(dir, "results"),
        PROFILES_DIR: path.join(dir, "profiles"), ACT_CAP: "100000", ACT_RATE: "100000",
        TURN_MS: String(TURN), SAVE_MS: String(SAVE), GRACE_MS: "800", HOLD_MS: "60000",
        BOT_ANSWER_MS: "5", OFFER_MS: "30", PEOPLE_FIRST_MS: "5000" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    active.set(dir, host);
    host.stderr.on("data", d => { stderr += d; });
    host.stdout.on("data", d => { const match = String(d).match(/listening (\d+)/); if (match) port = +match[1]; });
    host.on("error", e => { error = e; });
    await until(() => port, "host listening", 15000);
  }
  async function connect(i, hello, occupied) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const c = { ws, send: m => ws.send(JSON.stringify({ ...c.state?.actionStamp, cid: String(++serial), ...m })) };
    peers[i] = c;
    ws.on("error", e => { if (!host.killed) error = e; });
    ws.on("message", raw => {
      const m = JSON.parse(raw);
      if (m.type === "error" && occupied && m.message === "Seat is taken.") c.refused = true;
      else if (m.type === "error") error = Error(m.message);
      if (m.type === "welcome") c.welcome = m;
      if (m.type === "state") {
        // A rematch counts seq from the start again, so an older game's views go.
        if (!c.views || m.game.seq < c.state.game.seq) c.views = new Map();
        c.state = m;
        c.views.set(m.game.seq, m.game);
      }
      if (m.type === "seats") c.seats = m.seats;
      if (m.type === "chat") c.chat = m;
      if (m.type === "tradeOffer") c.offer = m;
      if (m.type === "tradeClosed" && c.offer?.tradeId === m.tradeId) c.offer = null;
    });
    await once(ws, "open");
    const join = () => c.send({ type: "hello", name: ["Ash", "Bay", "Sky"][i], proto: PROTO, caps: ["expanded", "fog", "counter"], code, ...hello });
    join();
    if (occupied) {
      await until(() => c.refused, "second tab refused while first is live");
      occupied.close();
      await once(occupied, "close");
      join();
    }
    await until(() => c.welcome && (!hello.secret && !hello.watch || c.state), "welcome and view");
    if (hello.secret) assert.equal(c.welcome.secret, hello.secret, "rejoin secret");
    return c;
  }
  const disk = () => JSON.parse(readFileSync(path.join(dir, code + ".json"), "utf8"));
  let checkBooks;
  async function check(away = -1) {
    let room;
    await until(() => {
      const g = peers[2].state?.game;
      if (!g || !peers.every((c, i) => i === away || c.state?.game.seq === g.seq &&
          c.state.game.players.every((p, j) => p.kind === g.players[j].kind))) return false;
      // Let autonomous bot offers resolve before comparing the disk and the wire.
      if (g.phase !== "over" && g.phase !== "discard" && g.players.some(p => p.id === g.current && p.kind === "bot")) return false;
      try { room = disk(); } catch (e) { if (e.code === "ENOENT") return false; throw e; }
      return room.game?.seq === g.seq && room.game.players.every((p, i) => p.kind === g.players[i].kind);
    }, "clients and save to settle");
    const g = room.game;
    assert.equal(g.players.length, size);
    assert.equal(room.fog ?? "off", fog);
    checkBooks ??= books(g);
    checkBooks(g);
    const seen = revealedFor(room);
    for (const [i, c] of peers.entries()) {
      if (i === away) continue;
      const seat = room.seats.find(s => s.id === c.welcome.you);
      const pid = i === 2 ? null : seat.pid;
      if (pid) assert.equal(c.welcome.secret, seat.secret, "saved secret");
      assert.equal(c.state.you, pid, "wrong seat");
      const view = c.state.game;
      if (g.phase !== "over") for (const p of view.players) if (p.id !== pid) {
        assert(!("resources" in p), "another hand visible");
        assert([...Object.values(p.hidden), ...Object.values(p.boughtThisTurn)].every(x => x === 0), "fortune visible");
      }
      assert.deepEqual(view, pid ? viewFor(g, pid, seen) : watchView(g, seen), "socket view differs from save");
    }
    return room;
  }
  async function rejoin(i, replace = false) {
    const old = peers[i];
    if (!replace) {
      old.ws.close();
      await once(old.ws, "close");
    }
    await connect(i, { secret: old.welcome.secret }, replace && old.ws);
    await until(() => old.ws.readyState === WebSocket.CLOSED, "old tab retired");
    assert.equal(peers[i].state.you, old.state.you, "seat after rejoin");
  }
  async function restart(room) {
    // Save one marker, then kill just as the host acknowledges the next.
    // Use the timestamp in the host echo. Both processes use the same clock.
    const text = "before crash";
    peers[0].send({ type: "chat", text });
    await until(() => disk().chat.some(m => m.text === text), "durable chat");
    await sleep(SAVE);
    const last = "at crash";
    peers[0].send({ type: "chat", text: last });
    await until(() => peers[0].chat?.text === last, "last acknowledgement");
    if (lateChat) await sleep(Math.max(0, peers[0].chat.at + SAVE + WRITE + 1 - Date.now()));
    const secrets = peers.slice(0, 2).map(c => c.welcome.secret);
    const exited = once(host, "exit");
    const age = Date.now() - peers[0].chat.at;
    host.kill("SIGKILL");
    await exited;
    const saved = disk();
    assert(saved.chat.some(m => m.text === text), "lost durable chat");
    if (age > SAVE + WRITE && !saved.chat.some(m => m.text === last)) {
      // A lost chat leaves the board playable. Fail the run, but finish counting all games.
      totals.faults++;
      process.exitCode = 1;
      console.error(`--seed ${seed} night ${n + 1} #3050 lost chat aged ${age} ms, SAVE_MS=${SAVE}\n${trace.join("\n")}`);
    }
    await start();
    // Read the restored board before a reconnect can arm a resumed turn.
    const watcher = await connect(2, { watch: true });
    assert.deepEqual(watcher.state.game, watchView(room.game, revealedFor(room)), "restored board");
    await Promise.all(secrets.map((secret, i) => connect(i, { secret })));
    for (const c of peers) assert.deepEqual(c.welcome.chat, saved.chat, "restart chat");
    assert.equal(game().seq, room.game.seq, "unexpected move across restart");
    assert(!peers.some(c => c.offer), "old offer restored");
    const restored = await check();
    assert.deepEqual(restored.game, room.game, "game after restart");
    const ids = r => r.seats.map(({ id, pid, secret }) => [id, pid, secret]);
    assert.deepEqual(ids(restored), ids(room), "seats after restart");
    return crashAfterMove(restored);
  }
  async function crashAfterMove(room) {
    const g = room.game;
    const actor = peers.slice(0, 2).find(c => c.state.you === g.current);
    const action = chooseBotAction(g, actor.state.you);
    actor.send(intent(action));
    await until(() => game().seq > g.seq && actor.state.game.seq > g.seq, `${action.type} before crash`);
    totals.moves++;
    const seq = actor.state.game.seq;
    const acked = Date.now();
    if (!lateChat) await sleep(SAVE + WRITE + 1);
    const old = [...peers];
    const exited = once(host, "exit");
    const age = Date.now() - acked;
    host.kill("SIGKILL");
    await exited;
    const saved = disk();
    if (age > SAVE + WRITE) assert(saved.game.seq >= seq, `#3050 lost ${action.type} aged ${age} ms, SAVE_MS=${SAVE}`);
    assert(saved.game.seq >= g.seq, "lost a move already on disk");
    if (saved.game.seq === g.seq) assert.deepEqual(saved.game, g, "saved board without the move");
    // The host may have saved a bot's next move just before the crash, too late for the sockets to show it.
    for (const c of old) {
      const view = c.views.get(saved.game.seq);
      const seen = revealedFor(saved);
      if (view) assert.deepEqual(view, c.state.you ? viewFor(saved.game, c.state.you, seen) : watchView(saved.game, seen), "saved board was never shown");
    }
    await start();
    const watcher = await connect(2, { watch: true });
    // A bot, or a turn that ran out while the host was down, may already have moved on from the saved board.
    if (watcher.state.game.seq === saved.game.seq) assert.deepEqual(watcher.state.game, watchView(saved.game, revealedFor(saved)), "restored board after move");
    await Promise.all([0, 1].map(i => connect(i, { secret: old[i].welcome.secret })));
    for (const c of peers.slice(0, 2)) assert.equal(c.state.you, old[peers.indexOf(c)].state.you, "seat after move crash");
    const restored = await check();
    assert(restored.game.seq >= saved.game.seq, "board went back after restart");
    return restored;
  }
  async function interrupt(kind, actor, i, room) {
    note(kind);
    const seq = game().seq;
    trace[trace.length - 1] += ` actor=${actor.state.you}`;
    if (["chat", "leave", "secondTab", "rejoin"].includes(kind)) trace[trace.length - 1] += ` seat=${i}`;
    if (kind === "chat") {
      const text = `hello ${serial}`;
      peers[i].send({ type: "chat", text });
      await until(() => peers.every(c => c.chat?.text === text), "chat echo");
    } else if (kind === "timeout") {
      await until(() => game().seq > seq, "timed-out turn did not advance");
      assert(game().current !== room.game.current || game().turn > room.game.turn || game().activation !== room.game.activation || game().phase === "over", "timeout did not pass");
    } else if (kind === "leave") {
      const old = peers[i];
      old.send({ type: "leave" });
      old.ws.close();
      await until(() => peers[1 - i].state.game.players.some(p => p.id === old.state.you && p.kind === "bot"), "bot takeover");
      await check(i);
      await connect(i, { secret: old.welcome.secret });
      await until(() => peers.every(c => c.state.game.players.some(p => p.id === old.state.you && p.kind === "human")), "human back");
    } else if (kind === "tradeDrop" || kind === "restart") {
      const ask = { type: "tradeAsk", give: {}, want: { grain: 1 } };
      actor.send(ask);
      await until(() => actor.offer, "open trade");
      const offer = actor.offer;
      if (kind === "restart") return restart(room);
      const other = actor === peers[0] ? 1 : 0;
      await rejoin(other);
      await until(() => peers[other].offer, "offer on rejoin");
      assert.deepEqual(peers[other].offer, offer);
      actor.send({ type: "tradeCancel", tradeId: offer.tradeId });
      await until(() => peers.every(c => !c.offer), "trade closed");
    } else await rejoin(i, kind === "secondTab");
    return check();
  }
  async function play(events) {
    checkBooks = null;
    let room = await check();
    let gap = 0;
    for (let step = 0; step < 3000; step++) {
      const g = room.game;
      if (g.phase === "over") {
        assert(g.winner);
        totals.games++;
        return;
      }
      const actor = peers.slice(0, 2).find(c => g.phase === "discard" ? g.discardNeeded[c.state.you] : c.state.you === g.current);
      assert(actor, `no human move in ${g.phase} at ${g.seq}`);
      if (events.length && g.phase === "main" && g.role !== "partner" && gap-- <= 0) {
        const [kind, i, delay] = events.shift();
        gap = delay;
        room = await interrupt(kind, actor, i, room);
        continue;
      }
      const action = chooseBotAction(g, actor.state.you);
      assert(action, `no action in ${g.phase}`);
      actor.send(intent(action));
      await until(() => game().seq > g.seq, `${actor.state.you} ${action.type}`);
      totals.moves++;
      room = await check();
    }
    throw Error("game did not finish");
  }
  try {
    await start();
    const lead = await connect(0, { variant: size > 4 ? "expanded" : "classic", fog });
    code = lead.welcome.code;
    await connect(1, {});
    lead.send({ type: "setVictoryTarget", value: 7 });
    for (let i = 2; i < size; i++) lead.send({ type: "addBot" });
    await until(() => lead.seats?.length === size, "bots");
    for (const c of peers) c.send({ type: "ready", value: true });
    await until(() => lead.seats.every(s => s.ready), "ready");
    lead.send({ type: "start" });
    await until(() => game(), "start");
    await connect(2, { watch: true });
    const bag = ["rejoin", "secondTab", "leave", "timeout", "chat", "restart", "tradeDrop"];
    const events = [];
    while (bag.length) events.push([bag.splice(Math.floor(rand() * bag.length), 1)[0], Math.floor(rand() * 2), Math.floor(rand() * 3)]);
    const first = events.splice(0, 4);
    await play(first);
    assert.equal(first.length, 0, "unplayed first-game events");
    note("rematch");
    peers[0].send({ type: "again" });
    await until(() => peers.every(c => c.state.game.phase !== "over"), "rematch");
    events.push(["rejoin", n % 2, 1], ["chat", 0, 0]);
    await play(events);
    assert.equal(events.length, 0, "unplayed events");
  } catch (e) {
    totals.faults++;
    console.error(`--seed ${seed} night ${n + 1}, ${size} seats fog ${fog}\n${trace.join("\n")}\n${e.stack}`);
    throw e;
  } finally {
    cleanup(dir);
  }
}

try {
  const nights = long ? 100 : 4;
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < nights) {
      await night(next++);
      if (long && totals.games % 40 === 0) console.log(`completed ${totals.games} games`);
    }
  }));
} catch {
  process.exitCode = 1;
} finally {
  console.log(`seed ${seed} ${JSON.stringify(totals)} ${Date.now() - started} ms`);
  if (process.exitCode) process.exit(1);
}
