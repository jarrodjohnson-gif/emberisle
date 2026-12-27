// #3046: how many tables can one host carry? Starts the real host on a temporary folder and an unused port, plays N tables
// against it with real sockets, and prints what each step cost. Numbers belong to the machine it runs on.
//
//   node server/host-load.mjs --tables 5 --seconds 30
//
// It takes no address, on purpose: it only ever talks to the host it started, so it can never be pointed at a live game.
// Report: docs/research/host-capacity-2026-12.md. The clients run in worker threads, so they do not share the host's thread.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { availableParallelism, cpus, tmpdir } from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import WebSocket from "ws";

// Four tables hold 15 people, 3 bots and 2 watchers. The fourth table is the six-seat island.
const MIX = [
  { people: 4, bots: 0, watchers: 0 },
  { people: 3, bots: 1, watchers: 0 },
  { people: 3, bots: 1, watchers: 1 },
  { people: 5, bots: 1, watchers: 1, variant: "expanded" },
];
const LIMIT_MS = 100; // the issue's line: 95 of 100 moves reach every player sooner than this
const WINDOW_S = 60; // a longer step prints one row per minute
const CHAT_S = 20; // a table says something this often
const TRADE = 0.3; // the share of turns in which a person asks the table for a trade
const WARM = 160; // a new table first plays up to this many moves without thinking, so the tables are at mixed stages
const WARMING = 12; // tables warming at once in one worker

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rank = (sorted, p) => (sorted.length ? sorted[Math.ceil(p * sorted.length) - 1] : null);

// ---------------------------------------------------------------- the clients (one worker thread each)

async function clients() {
  register("./hooks.mjs", import.meta.url);
  const [{ chooseBotAction }, { toIntent }, { PROTO, TABLE_CAPS }] = await Promise.all([
    import("../src/lib/game/ai.ts"),
    import("../src/lib/net/table.ts"),
    import("../src/lib/net/proto.ts"),
  ]);
  const { paceMs } = workerData;
  let port = workerData.port;
  const tables = [];
  const loop = monitorEventLoopDelay({ resolution: 5 });
  loop.enable();
  const fresh = () => ({ moves: [], bytes: 0, frames: 0, wire: 0, stateBytes: { 4: [0, 0, 0], 6: [0, 0, 0] }, finished: 0, closed: 0, errors: {} });
  let tally = fresh();
  const nonce = () => randomBytes(16).toString("hex");
  const vary = (ms) => ms * (0.4 + 1.2 * Math.random()); // mean `ms`

  class Table {
    constructor(i) {
      Object.assign(this, { i, ...MIX[i % MIX.length], warm: (i * 61) % WARM, seats: [], lobby: null, move: null, timer: null, drivenSeq: null, offer: null, asked: null, waiting: null });
      this.size = this.people + this.bots === 6 ? 6 : 4;
    }

    until(ok, what) {
      if (ok()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`table ${this.i} timed out: ${what} ${JSON.stringify(tally.errors)}`)), 120_000);
        this.waiting = () => {
          if (!ok()) return;
          clearTimeout(timer);
          this.waiting = null;
          resolve();
        };
      });
    }

    async open() {
      const host = this.connect({ name: `T${this.i} A`, ...(this.variant ? { variant: this.variant } : {}) });
      await this.until(() => host.code, "opening");
      this.code = host.code;
      for (let n = 1; n < this.people; n++) this.connect({ code: this.code, name: `T${this.i} ${"ABCDE"[n]}` });
      await this.until(() => this.seats.every((s) => s.code), "sitting down");
      for (let n = 0; n < this.bots; n++) host.send({ type: "addBot" });
      for (const seat of this.seats) seat.send({ type: "ready", value: true });
      await this.until(() => this.lobby?.length === this.people + this.bots && this.lobby.every((s) => s.ready), "ready");
      host.send({ type: "start" });
      await this.until(() => this.seats.every((s) => s.raw), "start");
      for (let n = 0; n < this.watchers; n++) this.connect({ code: this.code, watch: true });
      await this.until(() => this.warm <= 0, "warming up");
      this.talk();
    }

    // One socket, as the browser opens it: the same hello fields, the health probe every 30 s. It offers compression, as every
    // browser does, unless --plain says not to.
    connect(hello, seat = { raw: null, seq: null }) {
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { perMessageDeflate: !workerData.plain });
      seat.ws = ws;
      seat.read = 0;
      seat.send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
      if (!hello.watch && !this.seats.includes(seat)) this.seats.push(seat);
      const health = setInterval(() => seat.send({ type: "healthPing", nonce: nonce() }), 30_000);
      ws.on("open", () => seat.send({ type: "hello", proto: PROTO, caps: TABLE_CAPS, ...hello }));
      ws.on("error", () => {});
      ws.on("close", () => {
        clearInterval(health);
        if (seat.ws === ws && !this.down) tally.closed++;
      });
      ws.on("message", (data) => {
        tally.bytes += data.length;
        const read = ws._socket.bytesRead; // what crossed the network, which is less than the messages when the host compresses
        tally.wire += read - (seat.read ?? 0);
        seat.read = read;
        tally.frames++;
        const type = data.latin1Slice(9, data.indexOf(34, 9)); // {"type":"..."
        if (type === "state") this.onState(seat, data, hello.watch);
        else if (!hello.watch) this.onOther(seat, type, data);
      });
      return seat;
    }

    onOther(seat, type, data) {
      if (type === "welcome") Object.assign(seat, (({ code, secret }) => ({ code, secret }))(JSON.parse(data)));
      else if (type === "seats" && seat === this.seats[0]) this.lobby = JSON.parse(data).seats;
      else if (type === "tradeOffer" && seat === this.seats[0]) this.onOffer(JSON.parse(data));
      else if (type === "tradeClosed" && seat === this.seats[0]) this.offer = null;
      else if (type === "error") {
        const { message } = JSON.parse(data);
        tally.errors[message] = (tally.errors[message] ?? 0) + 1;
        if (this.move?.seat === seat) {
          seat.passes = !seat.passes; // a refused move: pass next time, then go back to the bot's choice
          this.move = null;
          this.schedule(1000);
        }
      }
      this.waiting?.();
    }

    // States are parsed only when a seat has to decide, as parsing every one would make the clients the slow part.
    onState(seat, data, watching) {
      const sum = tally.stateBytes[this.size];
      sum[0]++;
      sum[1] += data.length;
      sum[2] = Math.max(sum[2], data.length);
      if (watching) return;
      const at = data.lastIndexOf('"baseSeq":') + 10;
      seat.seq = parseInt(data.latin1Slice(at, at + 12), 10);
      seat.pid = data.latin1Slice(23, data.indexOf(34, 23)); // {"type":"state","you":"..., and a rematch may change it
      seat.raw = data;
      if (seat.back) seat.back = void seat.back();
      if (this.move && seat.seq !== this.move.seq) {
        this.move.left.delete(seat);
        if (!this.move.left.size) {
          if (!this.move.warm) tally.moves.push(performance.now() - this.move.at);
          this.move = null;
        }
      }
      if (this.seats.every((s) => s.seq === seat.seq) && this.seats.length === this.people && (this.drivenSeq !== seat.seq || !this.timer)) {
        this.drivenSeq = seat.seq;
        this.schedule(this.warm > 0 ? 0 : vary(paceMs));
      }
      this.waiting?.();
    }

    schedule(ms) {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => {
        this.timer = null;
        if (!this.down) this.act();
      }, ms);
    }

    // Whoever the game waits on moves. Nobody does when a host bot's own trade offer is open: its close brings a new state.
    act() {
      const { game } = JSON.parse(this.seats[0].raw);
      if (game.phase === "over") {
        if (this.over !== this.seats[0].seq) tally.finished++;
        this.over = this.seats[0].seq;
        this.asked = null;
        this.seats[0].send({ type: "again" });
        return this.schedule(5000);
      }
      this.over = null;
      const pid = game.phase === "discard" ? Object.keys(game.discardNeeded).find((p) => game.discardNeeded[p] > 0) : game.current;
      const seat = this.seats.find((s) => s.pid === pid);
      if (!seat) return;
      const state = JSON.parse(seat.raw);
      if (this.warm > 0) this.warm--;
      else if (this.trade(seat, state)) return this.schedule(2 * paceMs);
      if (this.offer?.from === pid) this.play(seat, state, { type: "tradeCancel", tradeId: this.offer.tradeId });
      const intent = (seat.passes && game.phase === "main" ? null : toIntent(chooseBotAction(state.game, pid) ?? {})) ?? { type: "pass" };
      this.move = { seat, seq: state.actionStamp.baseSeq, at: performance.now(), left: new Set(this.seats), warm: this.warm > 0 };
      this.play(seat, state, intent);
    }

    play(seat, state, intent) {
      seat.send({ ...intent, ...state.actionStamp, cid: nonce() });
    }

    trade(seat, { game, you, actionStamp }) {
      if (game.phase !== "main" || game.role === "partner" || this.asked === game.turn) return false;
      this.asked = game.turn;
      if (Math.random() > TRADE) return false;
      const held = Object.entries(game.players.find((p) => p.id === you).resources).sort((a, b) => b[1] - a[1]);
      if (held[0][1] < 2) return false;
      this.play(seat, { actionStamp }, { type: "tradeAsk", give: { [held[0][0]]: 1 }, want: { [held.at(-1)[0]]: 1 } });
      return true;
    }

    // Everyone else answers after a moment: Yes a third of the time when they hold the goods.
    onOffer(offer) {
      this.offer = offer;
      for (const seat of this.seats) {
        if (seat.pid === offer.from) continue;
        setTimeout(() => {
          if (this.offer !== offer || this.down) return;
          const state = JSON.parse(seat.raw);
          const mine = state.game.players.find((p) => p.id === seat.pid).resources;
          const yes = Math.random() < 1 / 3 && Object.entries(offer.want).every(([r, n]) => mine[r] >= n);
          this.play(seat, state, { type: "tradeAnswer", tradeId: offer.tradeId, yes });
        }, vary(paceMs / 2));
      }
    }

    talk() {
      setTimeout(() => {
        const seat = this.seats[Math.floor(Math.random() * this.seats.length)];
        if (Math.random() < 0.3) seat.send({ type: "react", emote: "🔥" });
        else seat.send({ type: "chat", text: "Anyone have grain? I can give you timber for it." });
        this.talk();
      }, vary(CHAT_S * 1000));
    }

    // The host is gone: every seat dials the new one at once and says hello with its secret.
    rejoin() {
      this.down = false;
      this.move = this.offer = null;
      const began = performance.now();
      return Promise.all(this.seats.map((seat) => new Promise((resolve) => {
        const late = setTimeout(() => resolve(null), 60_000);
        seat.seq = null;
        seat.back = () => { clearTimeout(late); resolve(performance.now() - began); };
        this.connect({ code: this.code, secret: seat.secret }, seat);
      })));
    }
  }

  const commands = {
    async open({ ids }) {
      const queue = ids.map((i) => new Table(i));
      tables.push(...queue);
      await Promise.all(Array.from({ length: WARMING }, async () => { while (queue.length) await queue.shift().open(); }));
    },
    reset() {
      tally = fresh();
      loop.reset();
    },
    read: () => ({ ...tally, lagMs: Math.max(0, loop.percentile(99) / 1e6 - 5) }),
    // How the bytes of one state split, over each table's newest one.
    sizes() {
      const out = { 4: {}, 6: {} };
      for (const t of tables) {
        const { game, ...rest } = JSON.parse(t.seats[0].raw);
        const add = (key, value) => { const s = (out[t.size][key] ??= [0, 0]); s[0]++; s[1] += Buffer.byteLength(JSON.stringify(value) ?? ""); };
        for (const [k, v] of Object.entries(game)) add(`game.${k}`, v);
        for (const [k, v] of Object.entries(rest)) add(k, v);
      }
      return out;
    },
    down() { for (const t of tables) { t.down = true; clearTimeout(t.timer); t.timer = null; } },
    async rejoin(m) {
      port = m.port;
      return (await Promise.all(tables.map((t) => t.rejoin()))).flat();
    },
  };
  parentPort.on("message", async ({ id, cmd, ...args }) => {
    try {
      parentPort.postMessage({ id, value: await commands[cmd](args) });
    } catch (err) {
      parentPort.postMessage({ id, error: err.stack });
    }
  });
}

// ---------------------------------------------------------------- the run

// Loaded into the test host beside its own code, so the host file stays untouched: it reads the process's own processor
// time and memory, which GET /metrics does not carry, and takes a profile. The host ends when this tool does.
function probe() {
  return `data:text/javascript,${encodeURIComponent(`
import inspector from "node:inspector";
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
let at = performance.now(), cpu = process.cpuUsage(), elu = performance.eventLoopUtilization(), low = Infinity, session;
setInterval(() => { low = Math.min(low, process.memoryUsage().heapUsed); }, 1000).unref();
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
process.on("message", ({ id, cmd, file }) => {
  const done = (value) => process.send({ id, value });
  if (cmd === "profile") {
    session = new inspector.Session();
    session.connect();
    session.post("Profiler.enable");
    return session.post("Profiler.start", () => done());
  }
  if (cmd === "profileEnd") return session.post("Profiler.stop", (err, { profile }) => { writeFileSync(file, JSON.stringify(profile)); done(); });
  const now = performance.now(), used = process.cpuUsage(cpu), loop = performance.eventLoopUtilization(elu), mem = process.memoryUsage();
  done({ cpuPct: (used.user + used.system) / 10 / (now - at), threadPct: loop.utilization * 100, rssMb: mem.rss / 1048576, heapMb: Math.min(low, mem.heapUsed) / 1048576 });
  at = now; cpu = process.cpuUsage(); elu = performance.eventLoopUtilization(); low = Infinity;
});`)}`;
}

// Calls with an answer, over a worker's port or the host's IPC channel.
function caller(port, post) {
  const open = new Map();
  let next = 0;
  let dead = null;
  port.on("message", ({ id, value, error }) => {
    const call = open.get(id);
    open.delete(id);
    if (error) call?.reject(new Error(error));
    else call?.resolve(value);
  });
  return {
    ask: (cmd, args = {}) => dead ? Promise.reject(dead) : new Promise((resolve, reject) => { open.set(++next, { resolve, reject }); post({ id: next, cmd, ...args }); }),
    fail(err) { dead = err; for (const call of open.values()) call.reject(err); open.clear(); },
  };
}

function options() {
  const usage = "node server/host-load.mjs --tables <n> --seconds <n per step> [--steps 4] [--from <n>] [--pace 3] [--plain] [--restart] [--profile <file>] [--json <file>]";
  try {
    const { values } = parseArgs({
      options: {
        tables: { type: "string", default: "5" }, seconds: { type: "string", default: "30" }, steps: { type: "string", default: "4" },
        from: { type: "string" }, pace: { type: "string", default: "3" }, restart: { type: "boolean", default: false }, plain: { type: "boolean", default: false }, profile: { type: "string" }, json: { type: "string" },
      },
    });
    // Without --from, the steps are even shares of --tables.
    const n = Object.fromEntries(["tables", "seconds", "steps", "pace", "from"].filter((k) => values[k] !== undefined).map((k) => [k, Number(values[k])]));
    for (const [k, v] of Object.entries(n)) if (!(v > 0) || (k !== "pace" && !Number.isInteger(v))) throw new Error(`--${k} must be a number above 0${k === "pace" ? "" : ", with no decimals"}`);
    if (n.from > n.tables) throw new Error("--from must not be above --tables");
    return { ...values, ...n };
  } catch (err) {
    console.error(`${err.message}\nThis tool takes no address: it only plays against a host it starts itself.\nUsage: ${usage}`);
    process.exit(2);
  }
}

async function main() {
  const opt = options();
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-load-"));
  let host;
  process.on("exit", () => {
    host?.child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));

  // The host gets the machine's own variables and the ones below, never a host setting left in this shell. The limits on new
  // tables and on messages are raised here because opening and warming hundreds of tables takes minutes, not hours.
  const system = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|home|userprofile|systemroot|windir|temp|tmp|tmpdir|lang)$/i.test(k)));
  const env = {
    ...system, PORT: "0", ROOMS_DIR: `${dir}/rooms`, RESULTS_DIR: `${dir}/results`, PROFILES_DIR: `${dir}/profiles`,
    ROOM_MAX: "100000", OPEN_CAP: "100000", OPEN_REFILL_MS: "1", ACT_CAP: "1000", ACT_RATE: "1000",
  };
  async function startHost() {
    const began = performance.now();
    const child = spawn(process.execPath, ["--import", probe(), "--import", "./register.mjs", "host.mjs"], {
      cwd: new URL(".", import.meta.url), env, stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    host = { child, stderr: "", ...caller(child, (m) => child.send(m)) };
    const mine = host;
    child.stderr.on("data", (d) => { mine.stderr = (mine.stderr + d).slice(0, 4000); });
    mine.port = await new Promise((resolve, reject) => {
      let out = "";
      child.stdout.on("data", (d) => { out = (out + d).slice(-200); const m = /host listening (\d+)/.exec(out); if (m) resolve(Number(m[1])); });
      child.on("exit", (code, signal) => {
        const err = new Error(`the host ended (${code ?? signal}): ${mine.stderr}`);
        reject(err);
        mine.fail(err);
      });
    });
    return performance.now() - began;
  }
  const health = async () => (await fetch(`http://127.0.0.1:${host.port}/metrics`)).json();

  try {
    await startHost();
    const workers = Array.from({ length: Math.max(1, Math.min(4, availableParallelism() - 1)) }, () => {
      const w = new Worker(new URL(import.meta.url), { workerData: { port: host.port, paceMs: opt.pace * 1000, plain: opt.plain } });
      const c = caller(w, (m) => w.postMessage(m));
      w.on("error", (err) => c.fail(err));
      return c;
    });
    const all = (cmd, args) => Promise.all(workers.map((w, i) => w.ask(cmd, typeof args === "function" ? args(i) : args)));
    console.log(`${cpus()[0]?.model.trim()}, ${availableParallelism()} cores, Node ${process.version}, ${process.platform}. The clients share this machine with the host.`);
    console.log(`A person thinks ${opt.pace} s before a move. ${opt.seconds} s a step.\n`);

    const rows = [];
    async function measure(tables, seconds, label = "") {
      await all("reset");
      await host.ask("read");
      const before = await health();
      const began = performance.now();
      await sleep(seconds * 1000);
      const secs = (performance.now() - began) / 1000;
      const [parts, own, after] = await Promise.all([all("read"), host.ask("read"), health()]);
      const sum = (f) => parts.reduce((n, p) => n + f(p), 0);
      const moves = parts.flatMap((p) => p.moves).sort((a, b) => a - b);
      const delta = (k) => after.counters[k] - before.counters[k];
      const state = (size) => { const [n, bytes] = [0, 1].map((i) => sum((p) => p.stateBytes[size][i])); return { frames: n, mean: n ? bytes / n : null, max: Math.max(...parts.map((p) => p.stateBytes[size][2])) }; };
      const errors = {};
      for (const p of parts) for (const [m, n] of Object.entries(p.errors)) errors[m] = (errors[m] ?? 0) + n;
      const row = {
        label, tables, sockets: after.gauges.sockets, secs, moves: moves.length, movesPerSec: moves.length / secs,
        toPlayersMs: { p50: rank(moves, 0.5), p95: rank(moves, 0.95), p99: rank(moves, 0.99), max: rank(moves, 1) },
        host: own, bytesPerSec: sum((p) => p.bytes) / secs, wirePerSec: sum((p) => p.wire) / secs, framesPerSec: sum((p) => p.frames) / secs, accepted: delta("actionsAccepted"), refused: delta("actionsRefused"),
        turnOut: delta("turnOut"), takeOver: delta("takeOver"), finished: sum((p) => p.finished), closed: sum((p) => p.closed), state4: state(4), state6: state(6), errors,
        clientLagMs: Math.max(...parts.map((p) => p.lagMs)), metrics: after,
      };
      if (!rows.length) console.log(HEAD);
      rows.push(row);
      console.log(line(row));
      return row;
    }

    const steps = [...new Set(Array.from({ length: opt.steps }, (_, i) => {
      if (opt.from === undefined || opt.steps === 1) return Math.ceil((opt.tables * (i + 1)) / opt.steps);
      return Math.round(opt.from + ((opt.tables - opt.from) * i) / (opt.steps - 1));
    }))];
    let opened = 0;
    for (const target of steps) {
      const ids = Array.from({ length: target - opened }, (_, i) => opened + i);
      await all("open", (w) => ({ ids: ids.filter((i) => Math.floor(i / MIX.length) % workers.length === w) }));
      opened = target;
      await sleep(3000);
      const last = target === steps.at(-1);
      if (last && opt.profile) {
        await host.ask("profile");
        await sleep(2000); // starting it stalls the host for a moment
      }
      for (let left = opt.seconds; left > 0; left -= WINDOW_S) await measure(target, Math.min(left, WINDOW_S));
      if (last && opt.profile) await host.ask("profileEnd", { file: path.resolve(opt.profile) });
    }

    const newest = rows.at(-1).metrics;
    console.log(`\nGET /metrics after the last step: ${JSON.stringify(newest)}`);
    const under = rows.filter((r) => r.toPlayersMs.p95 !== null && r.toPlayersMs.p95 < LIMIT_MS && !rows.some((x) => x.tables <= r.tables && !(x.toPlayersMs.p95 < LIMIT_MS)));
    console.log(under.length ? `Most tables with 95% of moves at every player under ${LIMIT_MS} ms: ${under.at(-1).tables}${under.at(-1).tables === opt.tables ? " (the most tried)" : ""}` : `No step kept 95% of moves under ${LIMIT_MS} ms.`);
    const errors = {};
    for (const r of rows) for (const [m, n] of Object.entries(r.errors)) errors[m] = (errors[m] ?? 0) + n;
    if (Object.keys(errors).length) console.log(`Refusals the players saw: ${Object.entries(errors).map(([m, n]) => `"${m}" ${n}`).join(", ")}`);

    const sizes = merge(await all("sizes"));
    for (const size of [4, 6]) if (Object.keys(sizes[size]).length) console.log(`One state message, ${size} seats, bytes by field: ${Object.entries(sizes[size]).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ")}`);

    let restart = null;
    if (opt.restart) {
      await all("down");
      await sleep(500);
      const gone = new Promise((r) => host.child.on("exit", r));
      host.child.kill("SIGKILL"); // as a crash: no last save
      await gone;
      const bootMs = await startHost();
      const back = (await all("rejoin", { port: host.port })).flat();
      const times = back.filter((ms) => ms !== null).sort((a, b) => a - b);
      restart = { players: back.length, back: times.length, bootMs, p50: rank(times, 0.5), p95: rank(times, 0.95), max: rank(times, 1) };
      console.log(`\nRestart: the host was killed and listened again after ${Math.round(bootMs)} ms. ${times.length} of ${back.length} players rejoined at once; a player had the game back after p50 ${fmt(restart.p50)}, p95 ${fmt(restart.p95)}, max ${fmt(restart.max)} ms. Then:`);
      await measure(opened, Math.min(opt.seconds, WINDOW_S), "after restart");
    }
    if (opt.profile) await printProfile(path.resolve(opt.profile));
    if (opt.json) writeFileSync(opt.json, JSON.stringify({ options: opt, rows, sizes, restart }, null, 1));
    if (host.stderr) console.log(`The host logged errors: ${host.stderr}`);
    const ended = new Promise((r) => host.child.on("exit", r));
    host.child.kill("SIGKILL");
    await ended;
    process.exit(0);
  } catch (err) {
    console.error("FAIL", err.message);
    process.exit(1);
  }
}

const fmt = (ms) => (ms === null || ms === undefined ? "-" : ms < 10 ? ms.toFixed(1) : String(Math.round(ms)));
const COLUMNS = [
  ["tables", (r) => r.tables], ["sockets", (r) => r.sockets], ["moves/s", (r) => r.movesPerSec.toFixed(1)],
  ["to players p50", (r) => fmt(r.toPlayersMs.p50)], ["p95", (r) => fmt(r.toPlayersMs.p95)], ["max ms", (r) => fmt(r.toPlayersMs.max)],
  ["/metrics p95", (r) => fmt(r.metrics.actionToBroadcastMs.p95)], ["lag p95", (r) => fmt(r.metrics.eventLoopLagMs.p95)], ["save p50", (r) => fmt(r.metrics.saveMs.p50)], ["save p95", (r) => fmt(r.metrics.saveMs.p95)],
  ["thread %", (r) => r.host.threadPct.toFixed(0)], ["cpu %", (r) => r.host.cpuPct.toFixed(0)], ["rss MB", (r) => r.host.rssMb.toFixed(0)], ["heap MB", (r) => r.host.heapMb.toFixed(0)],
  ["out MB/s", (r) => (r.bytesPerSec / 1e6).toFixed(2)], ["wire MB/s", (r) => (r.wirePerSec / 1e6).toFixed(2)], ["KB/move", (r) => (r.moves ? (r.wirePerSec * r.secs) / r.moves / 1e3 : 0).toFixed(0)],
  ["turnOut", (r) => r.turnOut], ["dropped", (r) => r.closed], ["won", (r) => r.finished], ["client lag", (r) => fmt(r.clientLagMs)],
];
const HEAD = `| ${COLUMNS.map(([h]) => h).join(" | ")} |\n|${COLUMNS.map(() => "---:|").join("")}`;
const line = (row) => `| ${COLUMNS.map(([, f]) => f(row)).join(" | ")} |`;

function merge(parts) {
  const out = { 4: {}, 6: {} };
  for (const size of [4, 6]) for (const key of new Set(parts.flatMap((p) => Object.keys(p[size])))) {
    const [n, bytes] = [0, 1].map((i) => parts.reduce((a, p) => a + (p[size][key]?.[i] ?? 0), 0));
    out[size][key] = bytes / n;
  }
  return out;
}

// Busy time by function: its own, and with everything it called.
async function printProfile(file) {
  const { readFileSync } = await import("node:fs");
  const { nodes, samples, timeDeltas } = JSON.parse(readFileSync(file, "utf8"));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) for (const c of n.children ?? []) byId.get(c).parent = n;
  const name = ({ callFrame: f }) => `${f.functionName || "(anonymous)"}${f.url ? ` ${f.url.split("/").slice(-1)[0]}:${f.lineNumber + 1}` : ""}`;
  // The probe's own work is not the host's.
  const tool = (n) => Boolean(n) && (n.callFrame.url.startsWith("data:") || n.callFrame.url === "node:inspector" || tool(n.parent));
  const ours = (n) => /\/(server|src)\/[^/]|\/node_modules\/ws\//.test(n.callFrame.url);
  const own = new Map();
  const total = new Map();
  let busy = 0;
  samples.forEach((id, i) => {
    const node = byId.get(id);
    if (["(idle)", "(program)"].includes(node.callFrame.functionName) || tool(node)) return;
    const us = timeDeltas[i];
    busy += us;
    own.set(name(node), (own.get(name(node)) ?? 0) + us);
    const seen = new Set();
    for (let n = node; n?.parent; n = n.parent) if (ours(n)) seen.add(name(n));
    for (const key of seen) total.set(key, (total.get(key) ?? 0) + us);
  });
  const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, us]) => `  ${((100 * us) / busy).toFixed(1).padStart(5)}%  ${k}`).join("\n");
  console.log(`\nProfile of the last step (${file}), share of the host's busy time.\nOwn time:\n${top(own, 18)}\nWith what it called:\n${top(total, 30)}`);
}

if (isMainThread) await main();
else await clients();
