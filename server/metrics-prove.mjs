// #2399 (G4): GET /metrics on the real host. Three table.ts seats play 40 moves and /metrics counts exactly those, with a p95
// action-to-broadcast time under 250 ms. A dropped seat that comes back is one rejoin; one that stays away is one takeOver,
// then one letGo; an idle seat is a turnOut. Only a loopback request that no proxy relayed gets an answer, and the answer
// holds numbers only: no table code, name, secret or chat line.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { connectTable } from "../src/lib/net/table.ts";
import { samples } from "./metrics.mjs";

const N = 40;
const P95_MS = 250;
const CHAT = "Lanterns out by the harbor";
// The first redial comes 1 s after a drop, well inside GRACE. TURN is far longer than a scripted seat ever waits.
const GRACE = 4000;
const HOLD = 6000;
const TURN = 8000;
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-metrics-"));
let host;
let stderr = "";
process.on("exit", () => { host?.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));

const waiters = new Set();
const wake = () => { for (const w of [...waiters]) if (w.cond()) { waiters.delete(w); clearTimeout(w.timer); w.resolve(); } };
const until = (cond, what, ms = 10_000) => cond() ? Promise.resolve() : new Promise((resolve, reject) => {
  waiters.add({ cond, resolve, timer: setTimeout(() => reject(new Error(`timed out: ${what} ${stderr}`)), ms) });
});

function player(name) {
  const p = { name, code: null, secret: null, state: null, you: null, welcomes: 0, errors: [], chats: 0, watching: 0 };
  const on = (fn) => (m) => { fn(m); wake(); };
  p.t = connectTable(`ws://127.0.0.1:${port}`, {
    welcome: on((m) => { p.welcomes++; p.code = m.code; p.secret = m.secret; }),
    seats: on((m) => { p.seats = m.seats; p.watching = m.watching; }),
    state: on((m) => { p.state = m.game; p.you = m.you; }),
    chat: on(() => p.chats++),
    error: on((e) => p.errors.push(e)),
  }, WebSocket);
  return p;
}

let port;
const ask = (init) => fetch(`http://127.0.0.1:${port}/metrics`, init);
// fetch sets its own Host, so these cases go out through node:http. Headers are sent in the order given.
const raw = (headers, at = "127.0.0.1") => new Promise((resolve, reject) => {
  http.get({ host: at, port, path: "/metrics", headers, setHost: false }, (res) => {
    let text = "";
    res.on("data", (d) => { text += d; });
    res.on("end", () => resolve({ status: res.statusCode, text }));
  }).on("error", reject);
});
async function read() {
  const res = await ask();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), null, "no other site may read it");
  const text = await res.text();
  return { text, ...JSON.parse(text) };
}
// Polls /metrics until `ok` holds: these counters move on the host's own timers.
async function readUntil(ok, what, ms) {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    const m = await read();
    if (ok(m)) return m;
    if (Date.now() > end) throw new Error(`timed out: ${what} ${JSON.stringify(m.counters)}`);
  }
}

try {
  // The percentiles are nearest rank over the newest samples only.
  const s = samples(100);
  assert.deepEqual(s.read(), { p50: null, p95: null, max: null, samples: 0 });
  for (let i = 1; i <= 200; i++) s.add(i);
  assert.deepEqual(s.read(), { p50: 150, p95: 195, max: 200, samples: 100 });

  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: `${dir}/rooms`, RESULTS_DIR: `${dir}/results`, PROFILES_DIR: `${dir}/profiles`, ACT_CAP: "1000", ACT_RATE: "1000", GRACE_MS: String(GRACE), HOLD_MS: String(HOLD), TURN_MS: String(TURN) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stderr.on("data", (d) => { stderr += d; });
  port = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
    host.on("exit", (c) => reject(new Error(`host exited ${c}: ${stderr}`)));
  });

  const boot = await read();
  assert.deepEqual(boot.gauges, { rooms: 0, seated: 0, watchers: 0, sockets: 0, unsaved: 0 });
  assert(Object.values(boot.counters).every((n) => n === 0), "every counter starts at 0");

  // Three seats and a watcher.
  const seats = ["Emberlyn", "Tidewater", "Pinecone"].map(player);
  const [a, b, c] = seats;
  a.t.open({ name: a.name });
  await until(() => a.code, "welcome");
  for (const p of [b, c]) p.t.join(a.code, { name: p.name });
  await until(() => b.code && c.code, "joins");
  for (const p of seats) p.t.ready(true);
  await until(() => a.seats?.length === 3 && a.seats.every((x) => x.ready), "ready");
  a.t.start();
  await until(() => seats.every((p) => p.state), "start");
  const w = player("watcher");
  w.t.watch(a.code);
  await until(() => a.watching === 1 && w.state, "watcher");
  a.t.say(CHAT);
  await until(() => seats.every((p) => p.chats), "chat");

  // N moves, each picked by the practice bot from that seat's own view and sent once every seat has the state before it.
  for (let sent = 0; sent < N; sent++) {
    const seq = a.state.seq;
    const actor = seats.find((p) => (a.state.phase === "discard" ? (a.state.discardNeeded[p.you] ?? 0) > 0 : p.you === a.state.current));
    assert(actor.t.act(chooseBotAction(actor.state, actor.you)), "the move was sent");
    await until(() => seats.every((p) => p.state.seq > seq && p.state.seq === a.state.seq), `move ${sent + 1}`);
  }
  assert.deepEqual(seats.flatMap((p) => p.errors), [], "no scripted move was refused");
  // Read at once too, while the last move may still be waiting for the disk: that must not change any other gauge.
  const now = await read();
  assert.deepEqual(now.gauges, { rooms: 1, seated: 3, watchers: 1, sockets: 4, unsaved: now.gauges.unsaved });
  assert([0, 1].includes(now.gauges.unsaved), `unsaved ${now.gauges.unsaved} with one table`);
  const played = await readUntil((m) => m.gauges.unsaved === 0, "the last move on disk", 5000);
  assert.equal(played.counters.actionsAccepted, N);
  assert.equal(played.counters.actionsRefused, 0);
  assert.equal(played.counters.saveFailures, 0, "no save failed");
  assert.equal(played.actionToBroadcastMs.samples, N, "one time per accepted move");
  assert(played.actionToBroadcastMs.p95 > 0 && played.actionToBroadcastMs.p95 < P95_MS, `p95 ${played.actionToBroadcastMs.p95} ms`);
  assert(played.saveMs.samples > 0 && played.saveMs.p50 > 0 && played.saveMs.p95 >= played.saveMs.p50, "saves are timed");
  assert.deepEqual(played.gauges, { rooms: 1, seated: 3, watchers: 1, sockets: 4, unsaved: 0 });
  assert(played.counters.messagesIn > N && played.counters.messagesOut > N * 4, "frames are counted both ways");
  assert.deepEqual([played.counters.turnOut, played.counters.takeOver, played.counters.rejoins, played.counters.letGo], [0, 0, 0, 0]);
  await readUntil((m) => m.eventLoopLagMs.samples > 0 && m.eventLoopLagMs.p95 >= 0, "event-loop lag", 5000);
  console.log(`${N} moves: accepted ${played.counters.actionsAccepted}, action to broadcast p50 ${played.actionToBroadcastMs.p50} ms, p95 ${played.actionToBroadcastMs.p95} ms, save p95 ${played.saveMs.p95} ms`);

  // A move out of turn is refused and is not timed.
  const idle = seats.find((p) => p.you !== p.state.current);
  idle.t.act({ type: "roll" });
  await until(() => idle.errors.length, "the refusal");
  const refused = await read();
  assert.deepEqual([refused.counters.actionsAccepted, refused.counters.actionsRefused, refused.actionToBroadcastMs.samples], [N, 1, N]);

  // Numbers only, under the documented keys.
  const numbers = (v) => v === null || (typeof v === "number" ? Number.isFinite(v) : typeof v === "object" && !Array.isArray(v) && Object.values(v).every(numbers));
  const { text, ...body } = refused;
  assert(numbers(body), text);
  assert.deepEqual(Object.keys(body), ["uptimeSec", "gauges", "counters", "actionToBroadcastMs", "saveMs", "eventLoopLagMs"]);
  assert.deepEqual(Object.keys(body.counters), ["messagesIn", "messagesOut", "actionsAccepted", "actionsRefused", "turnOut", "takeOver", "rejoins", "letGo", "saveFailures"]);
  for (const secret of [a.code, CHAT, ...seats.flatMap((p) => [p.name, p.secret])]) assert(secret && !text.includes(secret), `the body holds ${secret}`);

  // Everyone but the host PC gets the same bare 404 as any missing file.
  const lan = Object.values(networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal)?.address;
  const outside = [
    ["cf-connecting-ip", { headers: { "cf-connecting-ip": "203.0.113.7" } }],
    ["an empty cf-connecting-ip", { headers: { "cf-connecting-ip": "" } }],
    ["x-forwarded-for", { headers: { "x-forwarded-for": "203.0.113.7" } }],
    ["forwarded", { headers: { forwarded: "for=203.0.113.7" } }],
    ["POST", { method: "POST" }],
  ];
  for (const [what, init] of outside) {
    const res = await ask(init);
    assert.equal(res.status, 404, what);
    assert.equal(await res.text(), "", what);
  }
  // Node drops headers past its default count without a word, which would hide the tunnel's own behind a visitor's padding.
  const padding = Array.from({ length: 1100 }, (_, i) => [`a${i}`, "1"]).flat();
  const own = ["Host", `127.0.0.1:${port}`];
  const byHeader = [
    ["1,100 headers ahead of cf-connecting-ip", [...own, ...padding, "cf-connecting-ip", "203.0.113.7"], 404],
    ["the tunnel's host name", ["Host", "play.example.com"], 404],
    ["a host name that starts like this machine's", ["Host", "localhost.example.com"], 404],
    ...(lan ? [["a network address", own, 404, lan]] : []),
    ["localhost", ["Host", `localhost:${port}`], 200],
  ];
  for (const [what, headers, status, at] of byHeader) {
    const res = await raw(headers, at);
    assert.equal(res.status, status, what);
    if (status === 404) assert.equal(res.text, "", what);
    if (status === 404) outside.push([what]);
  }
  console.log(`404 for ${outside.map(([what]) => what).join(", ")}`);

  // A drop and the client's own redial.
  b.t.drop();
  await until(() => b.welcomes === 2, "the redial");
  assert.equal((await read()).counters.rejoins, 1);

  // A seat that stays away: the bot takes it after the grace, then the hold lets it go.
  c.t.close(false);
  const taken = await readUntil((m) => m.counters.takeOver === 1, "takeOver", GRACE + 5000);
  assert.equal(taken.counters.letGo, 0);
  const gone = await readUntil((m) => m.counters.letGo === 1, "letGo", HOLD - GRACE + 5000);
  assert.deepEqual([gone.gauges.seated, gone.counters.takeOver, gone.counters.rejoins], [2, 1, 1]);

  // Nobody moves, so the host moves for the seat on turn. That is a turnOut, not one of the seats' own actions.
  const out = await readUntil((m) => m.counters.turnOut >= 1, "turnOut", TURN + 5000);
  assert.equal(out.counters.actionsAccepted, N);
  console.log(`rejoins ${out.counters.rejoins}, takeOver ${out.counters.takeOver}, letGo ${out.counters.letGo}, turnOut ${out.counters.turnOut}`);
  assert.equal(stderr, "", "the host logged no error");
  console.log("metrics prove ok");
  process.exit(0);
} catch (e) {
  console.log("FAIL", e.message);
  process.exit(1);
}
