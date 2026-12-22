// #2049: the saved seat belongs to the host that gave it. Two real hosts, one Vite page:
// 1. Seated in play on host A, the page opened with ?host= host B sends B no hello carrying a secret, and the saved seat stays.
// 2. Back on host A, the seat rejoins: the board shows and "Back at the table" is announced.
// 3. An entry saved before the host was (no `host`) still rejoins host A once, and its welcome writes the host.
// 4. A seat on host A whose table is gone is still cleared quietly (#259).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";

const dirs = [];
const hosts = [];
let vite, browser;
const cleanup = () => {
  for (const h of hosts) h.kill("SIGKILL");
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};
process.on("exit", cleanup);

function startHost(name) {
  const dir = mkdtempSync(path.join(tmpdir(), `emberisle-seat-host-${name}-`));
  dirs.push(dir);
  const proc = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, GRACE_MS: "600000", HOLD_MS: "600000", TURN_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hosts.push(proc);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`host ${name} startup timed out`)), 10000);
    let out = "";
    proc.stdout.on("data", (d) => { out += d; const m = out.match(/listening (\d+)/); if (m) { clearTimeout(timer); resolve(`ws://127.0.0.1:${m[1]}/`); } });
    proc.once("exit", () => { clearTimeout(timer); reject(Error(`host ${name} exited before startup`)); });
  });
}

// Every frame this page sends, with the socket's URL.
const spy = () => {
  const sent = (window.__sent = JSON.parse(sessionStorage.getItem("sent") || "[]"));
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    send(raw) {
      sent.push({ url: this.url, raw: String(raw) });
      sessionStorage.setItem("sent", JSON.stringify(sent));
      return super.send(raw);
    }
  };
};

try {
  const [hostA, hostB] = await Promise.all([startHost("a"), startHost("b")]);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false }, logLevel: "error" });
  await vite.listen();
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`;
  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(spy);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const at = (host) => page.goto(`${origin}/?host=${encodeURIComponent(host)}`).then(() => page.waitForFunction(() => window.__emberisle));
  const seat = () => page.evaluate(() => localStorage.getItem("emberisle-seat"));
  const helloSecrets = (host) =>
    page.evaluate((host) => window.__sent.filter((f) => new URL(f.url).href === host).map((f) => JSON.parse(f.raw)).filter((m) => m.type === "hello" && "secret" in m), host);

  // Sit at a table on host A, with three bots, and start the game.
  await at(hostA);
  await page.evaluate(() => window.__emberisle.getState().hostTable("private"));
  await page.waitForFunction(() => window.__emberisle.getState().screen === "lobby" && localStorage.getItem("emberisle-seat"), null, { timeout: 15000 });
  for (let n = 2; n <= 4; n++) {
    await page.evaluate(() => window.__emberisle.getState().addBot());
    await page.waitForFunction((n) => window.__emberisle.getState().seats.length === n, n, { timeout: 15000 });
  }
  await page.evaluate(() => window.__emberisle.getState().setReady(true));
  await page.waitForFunction(() => window.__emberisle.getState().seats.every((s) => s.ready), null, { timeout: 15000 });
  await page.evaluate(() => window.__emberisle.getState().startTable());
  await page.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state, null, { timeout: 15000 });
  const code = await page.evaluate(() => window.__emberisle.getState().code);
  const saved = await seat();
  console.log(`seated on host A ${hostA} at ${code}: ${saved.replace(/"secret":"[^"]+"/, '"secret":"…"')}`);

  // 1. The same browser opens a page for host B.
  await at(hostB);
  await page.waitForTimeout(2500);
  const toB = await helloSecrets(hostB);
  console.log(`hello frames carrying a secret sent to host B: ${toB.length}`);
  assert.equal(toB.length, 0, `host B received a hello with host A's seat secret: ${JSON.stringify(toB)}`);
  assert.equal(await seat(), saved, "the page for host B changed the saved seat");
  const onB = await page.evaluate(() => { const g = window.__emberisle.getState(); return { screen: g.screen, error: g.error }; });
  assert.deepEqual(onB, { screen: "title", error: null }, "the page for host B is not a quiet title");
  console.log("ok   host B: no secret sent, saved seat unchanged, quiet title");

  // 2. Back on host A, the seat rejoins.
  const sentBefore = (await helloSecrets(hostA)).length;
  await at(hostA);
  await page.waitForFunction(() => { const g = window.__emberisle.getState(); return g.screen === "play" && g.state && g.toast === "Back at the table"; }, null, { timeout: 15000 });
  assert.equal((await helloSecrets(hostA)).length, sentBefore + 1, "host A did not get the rejoin hello");
  assert.equal(JSON.parse(await seat()).host, hostA, "the saved seat does not name host A");
  console.log(`ok   host A: rejoined ${code}, board shown, "Back at the table"`);

  // 3. A legacy entry with no host rejoins host A once and is rewritten with the host.
  const { code: c, secret } = JSON.parse(await seat());
  await page.evaluate((v) => { localStorage.setItem("emberisle-seat", v); localStorage.setItem("emberisle-seat-live", JSON.parse(v).code); }, JSON.stringify({ code: c, secret }));
  await page.reload();
  await page.waitForFunction(() => { const g = window.__emberisle?.getState(); return g?.screen === "play" && g.state && g.toast === "Back at the table"; }, null, { timeout: 15000 });
  assert.deepEqual(JSON.parse(await seat()), { host: hostA, code: c, secret }, "the legacy entry was not rewritten with the host");
  console.log("ok   legacy entry: rejoined host A once, rewritten with the host");

  // The other way round: a seat for host B on host A's page stays put, and nothing is sent.
  const forB = JSON.stringify({ host: hostB, code: "QQQQ", secret: "b-secret" });
  await page.evaluate((v) => { localStorage.setItem("emberisle-seat", v); localStorage.removeItem("emberisle-seat-live"); }, forB);
  await at(hostA);
  await page.waitForTimeout(2500);
  assert.equal((await page.evaluate(() => window.__sent.filter((f) => f.raw.includes("b-secret")).length)), 0, "host A received host B's seat secret");
  assert.equal(await seat(), forB, "host A's page changed host B's saved seat");
  console.log("ok   host A's page: host B's seat untouched, nothing sent");

  // 4. A seat on host A whose table is gone is cleared quietly.
  await page.evaluate((v) => { localStorage.setItem("emberisle-seat", v); localStorage.setItem("emberisle-seat-live", "ZZZZ"); }, JSON.stringify({ host: hostA, code: "ZZZZ", secret: "gone" }));
  await page.reload();
  await page.waitForFunction(() => window.__emberisle?.getState().screen === "title" && !localStorage.getItem("emberisle-seat"), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => localStorage.getItem("emberisle-seat-live")), null);
  console.log("ok   gone table on host A: saved seat cleared");

  assert.deepEqual(errors, []);
  console.log("PASS seat-host-prove");
} catch (e) {
  console.log("FAIL", e?.stack ?? e);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await vite?.close();
  cleanup();
}
