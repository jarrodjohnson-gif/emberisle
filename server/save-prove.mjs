// G5: room saves are coalesced and asynchronous, against the real host. A burst of 50 changes is a few writes, the room
// file is valid JSON at every instant (also after kill -9 mid-burst), the last change is on disk within SAVE_MS, a
// SIGTERM or SIGINT flushes at once, and a table that closed is not written back. A lone chat or move is written at once,
// not SAVE_MS later, so a kill -9 soon after it loses nothing (#3050). A table that cannot be saved is tried again ever more
// slowly with a line in the log, not a flood, and one such table does not keep the others from being saved at a stop (#3059).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, existsSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "ws";

const SAVE_MS = 200;
const dirs = [];
const hosts = new Set();
process.on("exit", () => {
  for (const h of hosts) h.kill("SIGKILL");
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function start(dir, env = {}) {
  const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL(".", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, SAVE_MS: String(SAVE_MS), ACT_CAP: "100000", ACT_RATE: "100000", ...env },
  });
  hosts.add(host);
  host.exited = new Promise((r) => host.once("exit", (code, signal) => r({ code, signal })));
  let out = "";
  host.stderr.on("data", (d) => process.stderr.write(d));
  return new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => {
      out += d;
      const m = out.match(/listening (\d+)/);
      if (m) resolve({ host, port: Number(m[1]) });
    });
    host.once("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
}

async function seat(port, name, hello = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  const c = { ws, ready: false, welcome: null, seats: null, waiters: [] };
  ws.on("error", () => {});
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === "welcome") c.welcome = m;
    if (m.type === "seats") c.seats = m;
    if (m.type === "state") c.state = m;
    for (const w of c.waiters.splice(0)) w();
  });
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "hello", name, ...hello }));
  while (!c.welcome) await new Promise((r) => (c.waiters.push(r), setTimeout(r, 50)));
  c.toggle = () => ws.send(JSON.stringify({ type: "ready", value: (c.ready = !c.ready) }));
  return c;
}

const readRoom = (dir, code) => JSON.parse(readFileSync(path.join(dir, `${code}.json`), "utf8"));
const readyOnDisk = (dir, code) => readRoom(dir, code).seats[0].ready;
async function until(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    try {
      if (fn()) return Date.now() - t;
    } catch {}
    await wait(5);
  }
  assert.fail(`timed out: ${what}`);
}

// Counts every rename that lands on the room file, and parses the file on every tick: a half-written file would throw.
function observe(dir, code) {
  const o = { renames: [], reads: 0 };
  const w = watch(dir, (ev, name) => ev === "rename" && name === `${code}.json` && o.renames.push(Date.now()));
  const poll = setInterval(() => {
    if (!existsSync(path.join(dir, `${code}.json`))) return;
    o.reads++;
    try {
      JSON.parse(readFileSync(path.join(dir, `${code}.json`), "utf8"));
    } catch (e) {
      o.torn = e;
    }
  }, 1);
  o.stop = () => (w.close(), clearInterval(poll));
  return o;
}

// 1. A burst of 51 changes (odd, so the last state differs from the one on disk before it).
{
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(dir);
  const { host, port } = await start(dir);
  const a = await seat(port, "Ember");
  const code = a.welcome.code;
  await until(() => existsSync(path.join(dir, `${code}.json`)), 2000, "first save");
  await wait(SAVE_MS * 2);
  const obs = observe(dir, code);
  const t0 = Date.now();
  for (let i = 0; i < 51; i++) a.toggle();
  const sentIn = Date.now() - t0;
  const landed = await until(() => readyOnDisk(dir, code) === a.ready, SAVE_MS + 500, "last state on disk");
  await wait(SAVE_MS * 2);
  obs.stop();
  assert.equal(obs.torn, undefined, "the room file was never torn");
  assert.ok(obs.renames.length >= 1 && obs.renames.length <= 5, `51 changes -> ${obs.renames.length} writes`);
  const w2s = obs.renames.filter((t) => obs.renames.filter((u) => u >= t && u < t + 2000).length > 5);
  assert.equal(w2s.length, 0, "at most 5 writes in any 2 s window");
  assert.equal(readyOnDisk(dir, code), true, "final state exact");
  console.log(`burst: 51 changes in ${sentIn} ms -> ${obs.renames.length} write(s), ${obs.reads} reads all valid JSON, last state on disk ${landed} ms after the last change (SAVE_MS ${SAVE_MS})`);

  host.kill("SIGKILL");
  await host.exited;
}

// 2. kill -9 mid-burst: the file is whole, and a restarted host loads it.
{
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(dir);
  const first = await start(dir);
  const a = await seat(first.port, "Ember");
  const code = a.welcome.code;
  await until(() => existsSync(path.join(dir, `${code}.json`)), 2000, "first save");
  const obs = observe(dir, code);
  const burst = setInterval(() => a.ws.readyState === 1 && a.toggle(), 3);
  await wait(SAVE_MS * 3 + 50);
  first.host.kill("SIGKILL");
  await first.host.exited;
  clearInterval(burst);
  await wait(30);
  obs.stop();
  assert.equal(obs.torn, undefined, "the room file was whole while the burst ran");
  const onDisk = readRoom(dir, code);
  assert.equal(onDisk.code, code);
  assert.ok(obs.renames.length >= 2, "saves kept landing during the burst");
  const second = await start(dir);
  const b = new WebSocket(`ws://127.0.0.1:${second.port}`);
  b.on("error", () => {});
  await new Promise((r) => b.on("open", r));
  b.send(JSON.stringify({ type: "hello", code, secret: a.welcome.secret }));
  // The wait below only ends on a welcome: a refusal, or no answer in 10 s, fails here and says so.
  const noAnswer = setTimeout(() => assert.fail("the restarted host gave the seat no answer in 10 s"), 10_000);
  b.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.type === "error") assert.fail(`the restarted host refused the seat: ${m.message}`); });
  const got = await new Promise((r) => b.on("message", (raw) => JSON.parse(String(raw)).type === "welcome" && r(true)));
  assert.ok(got, "the restarted host loaded the room");
  clearTimeout(noAnswer);
  b.close();
  second.host.kill("SIGKILL");
  await second.host.exited;
  console.log(`kill -9 mid-burst: ${obs.renames.length} writes during the burst, ${obs.reads} reads all valid JSON, file loads on restart`);
}

// 3. A graceful stop flushes at once, even with a debounce far longer than the test.
for (const [signal, want] of [["SIGTERM", 143], ["SIGINT", 130]]) {
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(dir);
  const { host, port } = await start(dir, { SAVE_MS: "60000" });
  const a = await seat(port, "Ember");
  const code = a.welcome.code;
  a.toggle();
  await wait(100);
  assert.equal(existsSync(path.join(dir, `${code}.json`)), false, "nothing written inside the debounce");
  host.kill(signal);
  const { code: exit } = await host.exited;
  assert.equal(exit, want);
  assert.equal(readyOnDisk(dir, code), true, `${signal} flushed the last state`);
  console.log(`${signal}: debounce 60 s, nothing on disk, then the stop flushed the last state (exit ${exit})`);
}

// 4. A table that closes before its flush is not written back.
{
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(dir);
  const { host, port } = await start(dir, { SAVE_MS: "400", LOBBY_HOLD_MS: "100" });
  const a = await seat(port, "Ember");
  const code = a.welcome.code;
  a.toggle();
  a.ws.close();
  await wait(1200);
  assert.equal(existsSync(path.join(dir, `${code}.json`)), false, "a closed table is not resurrected");
  host.kill("SIGTERM");
  await host.exited;
  assert.equal(existsSync(path.join(dir, `${code}.json`)), false, "nor by the exit flush");
  console.log("a table closed before its flush stays deleted, also across the exit flush");
}

// 5. #3050: a lone chat and a lone move are written at once, not SAVE_MS later, also right after a restart. The debounce is
// far longer than a write, so a chat or move held back for it is not on disk when the host is killed.
{
  const LONG = 2500;
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(dir);
  const boot = () => start(dir, { SAVE_MS: String(LONG), PROFILES_DIR: `${dir}/profiles` });
  const say = (c, text) => c.ws.send(JSON.stringify({ type: "chat", text }));
  const chatted = (text) => readRoom(dir, code).chat.some((m) => m.text === text);
  let { host, port } = await boot();
  const a = await seat(port, "Ember");
  const code = a.welcome.code;
  for (let i = 0; i < 2; i++) a.ws.send(JSON.stringify({ type: "addBot" }));
  await until(() => a.seats.seats.length === 3, 2000, "two bots");
  a.toggle();
  a.ws.send(JSON.stringify({ type: "start" }));
  await until(() => a.state?.game.current === a.state?.you, 15000, "my roll for the first turn");
  await wait(LONG * 2 + 300); // any write still owed has gone out, and the table has been quiet for SAVE_MS since
  say(a, "alone");
  const chatMs = await until(() => chatted("alone"), LONG / 2, "a lone chat on disk");
  // A second change right behind it waits for the debounce, so a flood is still a few writes.
  say(a, "behind");
  await wait(300);
  assert.equal(chatted("behind"), false, "a change right behind a write waits its turn");
  await until(() => chatted("behind"), LONG + 1000, "the next write");
  await wait(LONG + 300);
  const before = a.state.game.seq;
  a.ws.send(JSON.stringify({ ...a.state.actionStamp, cid: "m1", type: "roll" }));
  await until(() => a.state.game.seq > before, 2000, "the roll accepted");
  const moveMs = await until(() => readRoom(dir, code).game.seq > before, LONG / 2, "a lone move on disk");
  host.kill("SIGKILL");
  await host.exited;
  assert.ok(readRoom(dir, code).game.seq > before, "the move survived kill -9");
  const { savedAt } = readRoom(dir, code);
  ({ host, port } = await boot());
  await seat(port, "Ember", { code, secret: a.welcome.secret });
  const againMs = await until(() => readRoom(dir, code).savedAt > savedAt, LONG / 2, "the first change after a restart on disk");
  host.kill("SIGKILL");
  await host.exited;
  console.log(`lone changes: chat on disk after ${chatMs} ms, move ${moveMs} ms, first change after a restart ${againMs} ms (SAVE_MS ${LONG}); chat and move survived kill -9`);
}

// 6. #3059: the rooms folder cannot be written for 5 s (a plain file stands in its place, so this also holds as root). A change
// every 50 ms makes a handful of tries, not one per SAVE_MS, and one log line. Once the folder is back, the newest state lands.
// The preload counts the tries itself: every room write starts by making the folder.
const COUNT_TRIES = `data:text/javascript,${encodeURIComponent(`
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  const { mkdir } = fs.promises;
  fs.promises.mkdir = (dir, ...rest) => {
    if (dir === process.env.ROOMS_DIR) process.stdout.write("try\\n");
    return mkdir(dir, ...rest);
  };
  syncBuiltinESMExports();
`)}`;

function listen(host) {
  const heard = { out: "", err: "" };
  host.stdout.on("data", (d) => (heard.out += d));
  host.stderr.on("data", (d) => (heard.err += d));
  heard.tries = () => heard.out.split("\n").filter((l) => l === "try").length;
  heard.lines = () => heard.err.split("\n").filter(Boolean);
  return heard;
}
const health = async (port) => (await fetch(`http://127.0.0.1:${port}/metrics`)).json();

async function outage(env, ms, every = 50) {
  const base = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(base);
  const dir = path.join(base, "rooms");
  const { host, port } = await start(dir, { RESULTS_DIR: `${base}/results`, PROFILES_DIR: `${base}/profiles`, NODE_OPTIONS: `--import=${COUNT_TRIES}`, ...env });
  const heard = listen(host);
  const a = await seat(port, "Ember");
  const code = a.welcome.code;
  await until(() => existsSync(path.join(dir, `${code}.json`)), 2000, "first save");
  await wait(SAVE_MS * 2);
  assert.equal((await health(port)).gauges.unsaved, 0, "everything is on disk before the outage");
  const before = heard.tries();
  renameSync(dir, `${dir}.away`);
  writeFileSync(dir, "");
  for (const end = Date.now() + ms; Date.now() < end; await wait(every)) a.toggle();
  if (!a.ready) a.toggle(); // the state on disk before the outage is not ready
  await wait(100);
  const down = { tries: heard.tries() - before, lines: heard.lines(), metrics: await health(port) };
  return { a, code, dir, host, port, heard, down };
}

async function recovers() {
  const { a, code, dir, host, port, heard, down } = await outage({}, 5000);
  assert.ok(down.tries >= 3 && down.tries <= 6, `5 s without a rooms folder made ${down.tries} tries`);
  assert.equal(down.lines.length, 1, `one log line, not ${down.lines.length}:\n${heard.err}`);
  assert.match(down.lines[0], new RegExp(`${code}.*\\(E[A-Z]+\\)`), "the line names the table and the error code");
  assert.equal(down.metrics.counters.saveFailures, down.tries, "every failed try is counted");
  assert.equal(down.metrics.gauges.unsaved, 1, "one table is not on disk");
  rmSync(dir);
  renameSync(`${dir}.away`, dir);
  assert.equal(readyOnDisk(dir, code), false, "the file is still the one from before the outage");
  const back = await until(() => readyOnDisk(dir, code) === true, 11_000, "the newest state on disk after the outage");
  await until(() => heard.out.includes("save works again"), 1000, "the log says saving works again");
  assert.ok(heard.out.includes(`save works again: table ${code}, after ${down.tries}`), heard.out);
  assert.equal(heard.lines().length, 1, "nothing else in the error log");
  const after = await health(port);
  assert.deepEqual([after.counters.saveFailures, after.gauges.unsaved], [down.tries, 0]);
  // The long waits are over too: the next change is written at once again.
  await wait(SAVE_MS * 2);
  a.toggle();
  await until(() => readyOnDisk(dir, code) === false, SAVE_MS + 300, "the next change on disk");
  host.kill("SIGKILL");
  await host.exited;
  return `outage: ${down.tries} tries and ${down.lines.length} log line in 5 s, newest state on disk ${back} ms after the folder came back`;
}

// An outage that lasts is said again every SAVE_LOG_MS (a minute; 1 s here), not on every try. Only one change is made here, so
// the tries go on, and it lands at the end, because the host still owes that write.
async function reminds() {
  const { code, dir, host, heard, down } = await outage({ SAVE_LOG_MS: "1000" }, 5000, 5000);
  assert.ok(down.lines.length >= 2 && down.lines.length < down.tries, `${down.tries} tries, ${down.lines.length} lines:\n${heard.err}`);
  assert.match(down.lines[1], new RegExp(`${code} still not saved after \\d+ tries \\(E[A-Z]+\\)`));
  rmSync(dir);
  renameSync(`${dir}.away`, dir);
  await until(() => readyOnDisk(dir, code) === true, 11_000, "the one change made during the outage on disk");
  host.kill("SIGKILL");
  await host.exited;
  return `a lasting outage is said again: ${down.lines.length} lines for ${down.tries} tries`;
}

// A stop still saves every other table when one cannot be written and its temp file cannot be removed (a folder has its name).
async function stops() {
  const dir = mkdtempSync(path.join(tmpdir(), "emberisle-save-"));
  dirs.push(dir);
  const { host, port } = await start(dir, { SAVE_MS: "60000" });
  const heard = listen(host);
  const tables = [await seat(port, "Ember"), await seat(port, "Tide"), await seat(port, "Pine")];
  for (const t of tables) t.toggle();
  await wait(100);
  const [bad, ...good] = tables.map((t) => t.welcome.code);
  mkdirSync(path.join(dir, `${bad}.json.tmp`, "in the way"), { recursive: true });
  host.kill("SIGTERM");
  assert.equal((await host.exited).code, 143);
  for (const code of good) assert.equal(readyOnDisk(dir, code), true, "a table after the failing one is saved");
  assert.equal(existsSync(path.join(dir, `${bad}.json`)), false);
  assert.equal(heard.lines().length, 1, heard.err);
  assert.ok(heard.err.includes(bad), "the log names the table that was not saved");
  return "a stop with one table that cannot be written saved the other two";
}
for (const said of await Promise.all([recovers(), reminds(), stops()])) console.log(said);
console.log("save-prove ok");
