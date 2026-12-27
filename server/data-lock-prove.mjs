// #3112: one host per data folder. A second host on a running host's games stops with one plain line and changes no file,
// and nothing a dead host leaves behind keeps the next one from starting. Real hosts throughout.
// This file imports nothing from data-lock.mjs, so it also runs against a host without it, where the first case fails.
import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";

const SERVER = fileURLToPath(new URL(".", import.meta.url));
const HELD = "Another host is already using the games in ";

// A racer: only the lock, so many can start within a millisecond of each other.
if (process.argv[2] === "race") {
  const { lockFolders } = await import("./data-lock.mjs");
  process.once("message", async () => process.send({ won: (await lockFolders([process.argv[3]])) === null }));
  process.send("ready");
  setInterval(() => {}, 1000);
} else {
  await prove();
}

async function prove() {
  const { chooseBotAction } = await import("../src/lib/game/ai.ts");
  const { createGame } = await import("../src/lib/game/board.ts");
  const { applyAction } = await import("../src/lib/game/rules.ts");
  const began = Date.now();
  const root = mkdtempSync(path.join(tmpdir(), "emberisle-data-lock-"));
  const children = new Set();
  process.on("exit", () => {
    for (const c of children) c.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(130));
  const watchdog = setTimeout(() => { console.error("data-lock-prove FAILED: overall 150 s limit"); process.exit(1); }, 150_000);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const area = (name) => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    return dir;
  };
  const folders = (dir) => ({ ROOMS_DIR: path.join(dir, "rooms"), RESULTS_DIR: path.join(dir, "results"), PROFILES_DIR: path.join(dir, "profiles") });
  const lockOf = (dir) => path.join(dir, "rooms.lock");

  function seed(dir, code) {
    let g = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0, seed: 11 });
    while (g.phase !== "roll") {
      const result = applyAction(g, g.current, chooseBotAction(g, g.current));
      assert.ifError(result.error);
      g = result.state;
    }
    const seats = g.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
    mkdirSync(path.join(dir, "rooms"), { recursive: true });
    writeFileSync(path.join(dir, "rooms", `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game: g, seats, shape: 3, savedAt: Date.now() - 1000 }));
  }

  // One child, its output, and how it ended.
  function run(command, args, env, cwd = SERVER) {
    const child = spawn(command, args, { cwd, env: { ...process.env, GRACE_MS: "600000", HOLD_MS: "600000", TURN_MS: "600000", SAVE_MS: "20", ...env }, stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    const h = { child, out: "", err: "", port: null, code: undefined };
    h.settled = new Promise((resolve) => {
      child.stdout.on("data", (d) => {
        h.out += d;
        const m = h.out.match(/host listening (\d+)/);
        if (m) { h.port = Number(m[1]); resolve(); }
      });
      child.stderr.on("data", (d) => { h.err += d; });
      h.exited = new Promise((done) => child.once("close", (code, signal) => { children.delete(child); h.code = code ?? signal; resolve(); done(); }));
    });
    h.kill = (signal = "SIGKILL") => { child.kill(signal); return h.exited; };
    return h;
  }
  const host = (dir, env = {}) => run(process.execPath, ["--import", "./register.mjs", "host.mjs"], { PORT: "0", ...folders(dir), ...env });
  async function up(dir, why, env) {
    const h = host(dir, env);
    await h.settled;
    assert.ok(h.port, `${why}: the host starts (exit ${h.code}): ${h.err}`);
    return h;
  }
  const lines = (text) => text.split("\n").filter(Boolean);

  // Every file and folder below `dir`, by content and time.
  function picture(dir) {
    const all = {};
    for (const name of readdirSync(dir, { recursive: true }).sort()) {
      const file = path.join(dir, String(name));
      const s = statSync(file, { bigint: true });
      all[name] = `${s.mtimeNs} ${s.isDirectory() ? "folder" : createHash("sha256").update(readFileSync(file)).digest("hex")}`;
    }
    return all;
  }
  // Waits for two equal pictures 200 ms apart, and returns the second. The host writes a file as `.tmp` and renames it, so a
  // name can be gone between the listing and the read: the folder is not quiet yet, and the wait goes on. Only here. The
  // checks call picture() themselves, and there a file that goes away still fails.
  async function quiet(dir) {
    for (let last = null; ; await sleep(200)) {
      let now = null;
      try {
        now = picture(dir);
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      if (now && JSON.stringify(now) === JSON.stringify(last)) return now;
      last = now;
    }
  }

  async function join(port, code, pid) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const seen = [];
    ws.on("message", (raw) => seen.push(JSON.parse(String(raw))));
    await new Promise((resolve, reject) => ws.once("open", resolve).once("error", reject));
    ws.send(JSON.stringify({ type: "hello", code, secret: `${code}-${pid}` }));
    for (const end = Date.now() + 5000; !seen.some((m) => m.type === "state"); await sleep(10)) assert.ok(Date.now() < end, `${pid} gets no state: ${JSON.stringify(seen).slice(0, 300)}`);
    return ws;
  }

  // 1. A second host on the same folders, on another port and on the same one.
  const main = area("main");
  seed(main, "LKAA");
  const room = path.join(main, "rooms", "LKAA.json");
  let first = await up(main, "first host");
  let player = await join(first.port, "LKAA", "p0");
  const before = await quiet(main);
  assert.ok(Object.keys(before).some((n) => /rooms\.bak.*LKAA\.json$/.test(n)), "the picture covers the backups");
  for (const [why, PORT] of [["another port", "0"], ["the same port", String(first.port)]]) {
    const second = host(main, { PORT, HOLD_MS: "300" });
    await Promise.race([second.exited, sleep(6000)]);
    assert.ok(second.code !== undefined, `second host, ${why}: it kept running (${second.out.trim()}); the first host's saved game is ${existsSync(room) ? "still there" : "DELETED"}`);
    assert.deepEqual(picture(main), before, `second host, ${why}: no file changed, by content or by time`);
    assert.equal(second.code, 3, `second host, ${why}: exit code`);
    assert.equal(lines(second.err).length, 1, `second host, ${why}: one line, not:\n${second.err}`);
    assert.ok(second.err.startsWith(`${HELD}${path.join(main, "rooms")} (process ${first.child.pid}). Close that one first`), second.err);
    assert.equal(second.out, "", `second host, ${why}: says nothing else`);
    if (PORT === "0") console.log(second.err.trim());
  }
  console.log(`second host: refused on another port and on the same one, ${Object.keys(before).length} files and folders unchanged`);

  // Sharing only one of the two folders is refused too.
  for (const shared of ["ROOMS_DIR", "RESULTS_DIR"]) {
    const second = host(area(`only-${shared}`), { [shared]: folders(main)[shared] });
    await Promise.race([second.exited, sleep(6000)]);
    assert.equal(second.code, 3, `sharing only ${shared} is refused: ${second.out}${second.err}`);
    assert.ok(second.err.includes(folders(main)[shared]), second.err);
  }
  assert.deepEqual(picture(main), before, "sharing one folder: no file changed");
  console.log("one shared folder: refused");

  // `npm run night` says so before it builds. Its relative folders start at server/, as the host's do.
  {
    const dist = fileURLToPath(new URL("../dist/", import.meta.url));
    const built = existsSync(dist) ? statSync(dist).mtimeMs : null;
    const env = { ...folders(main), ROOMS_DIR: path.relative(SERVER, path.join(main, "rooms")), PORT: "8786" };
    const night = run(process.execPath, ["scripts/night.mjs"], env, path.dirname(path.resolve(SERVER)));
    await Promise.race([night.exited, sleep(20_000)]);
    assert.equal(night.code, 3, `night on the same games stops: ${night.out}${night.err}`);
    assert.ok(night.err.startsWith(HELD) && lines(night.err).length === 1 && !night.out, `night: one line, not:\n${night.out}${night.err}`);
    assert.equal(existsSync(dist) ? statSync(dist).mtimeMs : null, built, "night did not build");
    assert.deepEqual(picture(main), before, "night: no file changed");
    const { supervise } = await import("../scripts/night.mjs");
    let spawns = 0;
    const gave = supervise(() => { spawns++; return { once: (_, exit) => setImmediate(exit, 3, null), kill() {} }; }, { log: () => {} });
    assert.equal(await gave.done, 3);
    assert.equal(spawns, 1, "night does not restart a host that was refused");
    console.log("npm run night on the same games: refused before the build, no restarts");
  }

  // 2. The first host goes on saving, and its game loads after its own restart.
  player.send(JSON.stringify({ type: "chat", text: "still here" }));
  for (const end = Date.now() + 5000; !readFileSync(room, "utf8").includes("still here"); await sleep(20)) assert.ok(Date.now() < end, "the first host still saves");
  player.terminate();
  await first.kill("SIGTERM");
  first = await up(main, "restart");
  player = await join(first.port, "LKAA", "p0");
  player.terminate();
  assert.ok(readFileSync(room, "utf8").includes("still here"));
  console.log("first host: went on saving, and its game loaded after a restart");

  // 3. kill -9, then ten starts in a row, each killed the same way.
  const times = [];
  for (let i = 0; i < 10; i++) {
    await first.kill();
    const t = Date.now();
    first = await up(main, `start ${i + 1} after kill -9`);
    times.push(Date.now() - t);
    assert.equal(first.err, "", "a leftover lock is cleared without a word");
  }
  // Waiting for a leftover to answer would take 3 s.
  assert.ok(Math.max(...times) < 2900, `each start is immediate: ${times.join(", ")} ms`);
  (await join(first.port, "LKAA", "p0")).terminate();
  console.log(`after kill -9: ten starts worked at once (${Math.min(...times)}-${Math.max(...times)} ms), the game is still there`);

  // A copy of the folders brings the running host's lock along, and belongs to nobody.
  {
    const copy = path.join(root, "copy");
    cpSync(main, copy, { recursive: true });
    const other = await up(copy, "a copy of the folders");
    const { status } = await fetch(`http://127.0.0.1:${first.port}/metrics`);
    assert.equal(status, 200, "both hosts run");
    await other.kill();
    console.log("different folders: both hosts run, also on a copy made while the first was running");
  }

  // A paused host still has its games.
  if (process.platform !== "win32") {
    first.child.kill("SIGSTOP");
    const second = host(main);
    await Promise.race([second.exited, sleep(12_000)]);
    assert.equal(second.code, 3, `a paused host keeps its games: ${second.out}${second.err}`);
    console.log("a paused host: still keeps a second one out");
  }
  await first.kill();

  // 4. What a crash, a power cut or a reboot can leave. This process stands for the program that has the old id now.
  const closed = await new Promise((resolve) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
  const web = http.createServer((_, res) => res.end("hello"));
  const chatty = net.createServer((s) => { s.on("error", () => {}); s.end("220 mail\r\n"); });
  for (const s of [web, chatty]) await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const token = "0123456789abcdef01234567";
  const owner = (port) => (lock) => { mkdirSync(lock); writeFileSync(path.join(lock, `owner-${process.pid}-${port}-${token}`), ""); };
  const leftovers = {
    "a process id that belongs to another program": owner(closed),
    "that, and its port to a web server": owner(web.address().port),
    "that, and its port to a program that speaks first": owner(chatty.address().port),
    "an empty lock folder": (lock) => mkdirSync(lock),
    "a stray file in the lock folder": (lock) => { mkdirSync(lock); writeFileSync(path.join(lock, ".DS_Store"), "x"); },
    "a plain file in place of the lock": (lock) => writeFileSync(lock, ""),
    "a half-made lock": (lock) => { mkdirSync(`${lock}-abc123`); },
  };
  let n = 0;
  for (const [why, leave] of Object.entries(leftovers)) {
    const dir = area(`leftover-${n++}`);
    mkdirSync(path.join(dir, "rooms"));
    leave(lockOf(dir));
    const t = Date.now();
    const h = await up(dir, why);
    assert.ok(Date.now() - t < 2900, `${why}: starts at once`);
    assert.equal(h.err, "", why);
    assert.deepEqual(readdirSync(dir).sort(), ["profiles", "results", "results.lock", "rooms", "rooms.lock"], `${why}: nothing left over`);
    assert.match(readdirSync(lockOf(dir)).join(), new RegExp(`^owner-${h.child.pid}-\\d+-[0-9a-f]{24}$`), `${why}: the new host has the lock`);
    await h.kill();
  }
  web.close();
  chatty.close();
  console.log(`leftovers: ${n} kinds cleared, each start at once`);

  // 5. A port another program has: one plain line, and nothing was created.
  {
    const dir = area("busy");
    const holder = net.createServer();
    await new Promise((resolve) => holder.listen(0, resolve));
    const { port } = holder.address();
    const h = host(dir, { PORT: String(port) });
    await Promise.race([h.exited, sleep(6000)]);
    assert.equal(h.code, 1, `busy port: exit code (${h.out}${h.err})`);
    assert.ok(h.err.startsWith(`Port ${port} is busy: `) && lines(h.err).length === 1, `busy port: one line, not:\n${h.err}`);
    assert.deepEqual(readdirSync(dir), [], "busy port: found before any folder is made");
    holder.close();
    console.log("busy port: one plain line, no start-up work done");
  }

  // 6. Two hosts at the same moment, 20 times: on new folders, then on ones a killed host left.
  {
    let dir;
    for (let i = 0; i < 20; i++) {
      if (i % 2 === 0) seed((dir = area(`moment-${i}`)), "LKBB");
      const pair = [host(dir), host(dir)];
      await Promise.all(pair.map((h) => h.settled));
      const ran = pair.filter((h) => h.port);
      assert.equal(ran.length, 1, `round ${i + 1}: ${ran.length} hosts run: ${pair.map((h) => h.err).join("")}`);
      const lost = pair.find((h) => !h.port);
      assert.equal(lost.code, 3, `round ${i + 1}: the other says why: ${lost.err}`);
      assert.ok(lost.err.startsWith(HELD), lost.err);
      assert.ok(existsSync(path.join(dir, "rooms", "LKBB.json")), `round ${i + 1}: the game is still saved`);
      await ran[0].kill();
    }
    console.log("two hosts in the same moment: exactly one ran, 20 of 20");
  }

  // The same with the lock alone and six at once, where the starts are much closer together.
  {
    const dir = area("race");
    for (let i = 0; i < 15; i++) {
      const racers = await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve) => {
        const c = fork(fileURLToPath(import.meta.url), ["race", path.join(dir, "rooms")], { cwd: SERVER, execArgv: [] });
        children.add(c);
        c.once("exit", () => children.delete(c));
        c.once("message", () => resolve(c));
      })));
      const answers = racers.map((c) => new Promise((resolve) => c.once("message", resolve)));
      for (const c of racers) c.send("go");
      const won = (await Promise.all(answers)).filter((a) => a.won).length;
      assert.equal(won, 1, `race ${i + 1}: ${won} of 6 took the lock`);
      await Promise.all(racers.map((c) => new Promise((resolve) => { c.once("exit", resolve); c.kill("SIGKILL"); })));
    }
    console.log("six at once on a killed host's lock: exactly one took it, 15 of 15");
  }
  clearTimeout(watchdog);
  console.log(`data-lock-prove ok (${Math.round((Date.now() - began) / 1000)} s)`);
  process.exit(0);
}
