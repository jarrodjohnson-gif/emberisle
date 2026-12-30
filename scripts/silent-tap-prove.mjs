// #3254: online, a tap into a connection that has gone silent without closing must be noticed from the tap itself.
// The real page plays through server/host.mjs behind a relay that can stop passing messages while both ends still read as
// open. Every case has its own page, table and relay, and all play at once.
//   1. Roll tapped into the silence: "Reconnecting" shows within 10 s, and a new tap reaches the host within 15 s, once.
//      The same right after a return from the background, when the host's health budget is used up.
//   2. A slow connection is never dropped: moves for a minute with every answer 2 s late, a move with only another
//      player's frame after it, and a page that stood still for 7 s and reads its answer just after.
// Every page is an iPhone 17 Pro Max (440 px wide, touch).
// SILENT_TAP_ONLY=<text> runs the cases whose name holds it. `-- --engine webkit` runs them in Safari's engine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import WebSocket, { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { chromium, devices, webkit } from "./proof-browser.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-silent-tap-"));
const { defaultBrowserType: _, ...PHONE } = devices["iPhone 17 Pro Max"];
const engine = process.argv.includes("--engine") && process.argv[process.argv.indexOf("--engine") + 1] === "webkit" ? webkit : chromium;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A three-person table in `phase` with p0 to move and no goods in any hand.
function table(code, phase) {
  const game = createGame({ humans: [{ name: "Ember" }, { name: "Joshua" }, { name: "Dune" }], bots: 0, seed: 14, wayfarerMode: "on" });
  Object.assign(game, { phase, rollOff: null, current: "p0", turn: 5, log: [] });
  for (const p of game.players) for (const r of Object.keys(p.resources)) p.resources[r] = 0;
  const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now(), wayfarerMode: "on" }));
}
table("SAAA", "roll");
table("BAAA", "roll");
table("LAAA", "main");
table("AAAA", "main");
table("FAAA", "main");

const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  // The host's own pinger is set far out, so only the page can notice the silence.
  env: { ...process.env, PORT: "0", PING_MS: "600000", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" },
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
host.stderr.on("data", (d) => (stderr += d));
process.on("exit", () => { host.kill(); rmSync(dir, { recursive: true, force: true }); });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

let browser, vite;
const relays = [];
try {
  const hostPort = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`host startup timeout: ${stderr}`)), 10_000);
    host.once("exit", (c) => reject(Error(`host exit ${c}: ${stderr}`)));
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
  });

  // `sent`: message types the page put on the wire. `reached`: those handed to the host. `answers`: those handed to the page.
  // silence() stops every connection open now, for good, with no close; later ones work. `delay` holds back the host's
  // messages, and `hold` keeps back the ones it returns true for.
  async function relay() {
    const net = { dials: 0, delay: 0, hold: () => false, sent: [], reached: [], answers: [], links: new Set() };
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    relays.push(server);
    await once(server, "listening");
    net.url = `ws://127.0.0.1:${server.address().port}`;
    net.silence = () => net.links.forEach((link) => (link.silent = true));
    server.on("connection", (page) => {
      net.dials++;
      const up = new WebSocket(`ws://127.0.0.1:${hostPort}`, { autoPong: false });
      const link = { silent: false };
      // A silent link does not answer the host's ping either, which is how the host lets a rejoin have the seat (#3054).
      up.on("ping", (data) => link.silent || up.pong(data));
      net.links.add(link);
      const ready = once(up, "open").catch(() => {});
      page.on("message", async (raw) => {
        const { type } = JSON.parse(String(raw));
        net.sent.push(type);
        await ready;
        if (link.silent || up.readyState !== 1) return;
        net.reached.push(type);
        up.send(String(raw));
      });
      up.on("message", (raw) => {
        const msg = JSON.parse(String(raw));
        if (net.hold(msg)) return;
        setTimeout(() => {
          if (link.silent || page.readyState !== 1) return;
          net.answers.push(msg.type);
          page.send(String(raw));
        }, net.delay);
      });
      for (const [from, to] of [[page, up], [up, page]]) {
        from.on("error", () => {});
        from.on("close", () => link.silent || to.close());
      }
    });
    return net;
  }

  const port = Number(process.env.VITE_PORT) || 18784;
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await vite.listen();
  browser = await engine.launch();
  const pageErrors = [];

  async function seat(code) {
    const net = await relay();
    const context = await browser.newContext(PHONE);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.addInitScript((code) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: `${code}-p0` }));
      localStorage.setItem("emberisle-seat-live", code);
      localStorage.setItem("emberisle-chat-open", "0");
      // Nothing here looks at the island, so it is not painted.
      for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    }, code);
    await page.goto(`http://127.0.0.1:${port}/?host=${net.url}`);
    await page.waitForFunction(() => window.__emberisle?.getState().state && window.__emberisle.getState().localId === "p0");
    // The welcome's own health check is answered before anything is measured.
    await until("the first health check", () => net.answers.includes("healthPong"), 10_000);
    assert.equal(net.dials, 1);
    return { net, page };
  }
  async function until(what, ok, ms) {
    const from = performance.now();
    while (!ok()) {
      if (performance.now() - from > ms) throw Error(`${what} never came in ${ms} ms`);
      await wait(20);
    }
  }
  const roll = (page) => page.getByRole("button", { name: "Roll", exact: true });
  const dispatch = (page, action) => page.evaluate((a) => window.__emberisle.getState().dispatch(a), action);
  const count = (list, type) => list.filter((t) => t === type).length;

  // Roll goes into the silence. The player hears of it, taps again, and exactly that second tap plays.
  async function tapIntoSilence({ net, page }) {
    net.silence();
    const from = performance.now();
    await roll(page).click();
    await until("Roll on the wire", () => count(net.sent, "roll") === 1, 2000);
    await page.getByTestId("connection-status").filter({ hasText: "Reconnecting" }).first().waitFor({ timeout: 10_000 - (performance.now() - from) }).catch(() => { throw Error(`"Reconnecting" is not on screen 10 s after the tap`); });
    const told = performance.now() - from;
    // A player who keeps tapping: the button may be off while the page redials.
    while (!count(net.reached, "roll")) {
      if (performance.now() - from > 15_000) throw Error("a new tap has not reached the host 15 s after the first");
      await roll(page).click({ timeout: 1000 }).catch(() => {});
      await wait(100);
    }
    const played = performance.now() - from;
    await page.waitForFunction(() => window.__emberisle.getState().state.phase !== "roll", null, { timeout: 5000 });
    await wait(1000);
    assert.equal(count(net.reached, "roll"), 1, "one roll reaches the host");
    assert.equal(net.dials, 2, "one redial");
    return `"Reconnecting" after ${Math.round(told)} ms, a new tap at the host after ${Math.round(played)} ms`;
  }
  const kept = async ({ net, page }) => {
    assert.equal(net.dials, 1, "no redial");
    assert.equal(await page.evaluate(() => window.__told), false, "\"Reconnecting\" never showed");
  };
  const watchTold = (page) => page.evaluate(() => {
    window.__told = false;
    window.__emberisle.subscribe((s) => { if (/^Reconnecting/.test(s.error ?? "")) window.__told = true; });
  });

  const cases = [
    ["Roll into a silent connection", "SAAA", tapIntoSilence],
    ["Roll into a silent connection, just back from the background", "BAAA", async (t) => {
      // The host answers two health checks at once: the welcome's and the first return's. The page keeps the next one back.
      const back = () => t.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
      await back();
      await until("the return's health check", () => count(t.net.answers, "healthPong") === 2, 3000);
      await back();
      await wait(1500);
      assert.equal(count(t.net.sent, "healthPing"), 2, "the health budget is used up");
      return tapIntoSilence(t);
    }],
    ["moves for a minute, every answer 2 s late", "LAAA", async (t) => {
      t.net.delay = 2000;
      await watchTold(t.page);
      // No goods, so each buy is refused: one answer each, and the table stays as it is.
      for (let i = 0; i < 12; i++) {
        await dispatch(t.page, { type: "buyCard" });
        await wait(5000);
      }
      assert.equal(count(t.net.reached, "buy"), 12, "every move reached the host");
      await kept(t);
      return "12 moves, no redial";
    }],
    ["another player's line comes, the move's own answer does not", "AAAA", async (t) => {
      await watchTold(t.page);
      t.net.hold = (msg) => msg.type === "error";
      await dispatch(t.page, { type: "buyCard" });
      await wait(3000);
      const p1 = new WebSocket(`ws://127.0.0.1:${hostPort}`);
      await once(p1, "open");
      p1.send(JSON.stringify({ type: "hello", code: "AAAA", secret: "AAAA-p1" }));
      await wait(7000);
      p1.close();
      await kept(t);
      return "no redial";
    }],
    // As when a phone sleeps through it: the 5 s are long over when the page runs again, and its answer is read just after.
    ["a page that stood still for 7 s, its answer read just after", "FAAA", async (t) => {
      await watchTold(t.page);
      t.net.delay = 7500;
      await t.page.evaluate(() => {
        window.__emberisle.getState().dispatch({ type: "buyCard" });
        for (const end = performance.now() + 7000; performance.now() < end;);
      });
      await wait(6000);
      assert.equal(count(t.net.answers, "error"), 1, "the answer came");
      await kept(t);
      return "no redial";
    }],
  ].filter(([name]) => name.includes(process.env.SILENT_TAP_ONLY ?? ""));

  const seated = [];
  for (const [, code] of cases) seated.push(await seat(code));
  const failed = [];
  await Promise.all(cases.map(async ([name, , play], i) => {
    try {
      console.log(`ok   ${name}: ${await play(seated[i])}`);
    } catch (e) {
      failed.push(name);
      const { net } = seated[i];
      console.log(`FAIL ${name}: ${e.message.split("\n")[0]} ${JSON.stringify({ dials: net.dials, sent: net.sent, reached: net.reached })}`);
    }
  }));
  assert.deepEqual(pageErrors, [], "no page errors");
  assert.deepEqual(failed, [], "every case passes");
  console.log("silent-tap-prove: PASS");
} finally {
  await browser?.close();
  await vite?.close();
  for (const r of relays) { r.clients.forEach((c) => c.terminate()); r.close(); }
  // The host may still be saving a room: let it exit before the exit handler removes its directory.
  if (host.exitCode === null) { host.kill(); await once(host, "exit"); }
}
process.exit(0);
