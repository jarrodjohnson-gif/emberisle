// #3086: a tap made while the page says "Reconnecting…" must never be lost without a word.
// The real page plays through server/host.mjs behind a relay that can cut the connection, keep it cut, and hold back the
// host's answers. `net.sent` is every message the page put on the wire.
//   1. Waiting room: Cancel ready, Add bot, Remove bot, the target, the number tokens and Start are each refused with the
//      "Reconnecting…" line and the error sound, and none is sent once the seat is back. The same holds in the gap between
//      the new socket opening and the host's welcome.
//   2. A name changed meanwhile, twice, is sent once with the last name, and the seat list shows it.
//   3. A name changed meanwhile goes nowhere when the player leaves for another table, or when the game started meanwhile.
//   4. After a game: I'll play again, Play again, the next target and the GG sound. In a game: needs and stickers.
// RECONNECT_TAPS_ONLY=<text> runs the cases whose name holds it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import WebSocket, { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { chromium } from "./proof-browser.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-reconnect-taps-"));
const REFUSED = "Reconnecting…";

// A saved three-person table in `phase`, for the cases that start in or after a game.
function table(code, phase) {
  const game = createGame({ humans: [{ name: "Ember" }, { name: "Joshua" }, { name: "Dune" }], bots: 0, seed: 14, wayfarerMode: "on" });
  Object.assign(game, { phase, rollOff: null, current: "p0", turn: 5, log: [], ...(phase === "over" ? { winner: "p2" } : {}) });
  const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now(), wayfarerMode: "on" }));
}
table("GAAA", "main");
table("VAAA", "over");
table("VBBB", "over");

const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", RENAME_MS: "0", OPEN_CAP: "100" },
  stdio: ["ignore", "pipe", "pipe"],
});
let stderr = "";
host.stderr.on("data", (d) => (stderr += d));
process.on("exit", () => { host.kill(); rmSync(dir, { recursive: true, force: true }); });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

let browser, vite, relay;
try {
  const hostPort = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`host startup timeout: ${stderr}`)), 10_000);
    host.once("exit", (c) => reject(Error(`host exit ${c}: ${stderr}`)));
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
  });

  // `down`: every connection is cut and every new one is refused. `held`: the host's frames wait here, in order.
  // `via`: the connection each message in `sent` came on.
  const net = { sent: [], down: false, held: null, socks: new Set(), via: new WeakMap() };
  net.cut = () => { net.down = true; for (const pair of net.socks) { pair.page.terminate(); pair.host.terminate(); } };
  net.release = () => { const queue = net.held; net.held = null; queue?.forEach((go) => go()); };
  net.asked = () => net.sent.map((m) => m.type).filter((t) => t !== "healthPing" && t !== "hello");
  relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  relay.on("connection", (page) => {
    if (net.down) return page.terminate();
    const pair = { page, host: new WebSocket(`ws://127.0.0.1:${hostPort}`) };
    net.socks.add(pair);
    const ready = once(pair.host, "open").catch(() => {});
    page.on("message", async (raw) => {
      const msg = JSON.parse(String(raw));
      net.via.set(msg, pair);
      net.sent.push(msg);
      await ready;
      if (pair.host.readyState === 1) pair.host.send(String(raw));
    });
    pair.host.on("message", (raw) => {
      const go = () => page.readyState === 1 && page.send(String(raw));
      if (net.held) net.held.push(Object.assign(go, { msg: JSON.parse(String(raw)) })); else go();
    });
    const end = () => { net.socks.delete(pair); page.close(); pair.host.close(); };
    page.on("close", end); pair.host.on("close", end);
    page.on("error", () => {}); pair.host.on("error", () => {});
  });

  const port = Number(process.env.VITE_PORT) || 18786;
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch();
  const pageErrors = [];

  // A page on the title, or with `code` back in `pid`'s seat at that saved table.
  async function open(code, pid) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.addInitScript(([code, pid]) => {
      if (code && !sessionStorage.getItem("seated")) {
        sessionStorage.setItem("seated", "1");
        localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: `${code}-${pid}` }));
        localStorage.setItem("emberisle-seat-live", code);
      }
      // The error cue, as it is played (src/lib/sound.ts `ui_error`).
      window.__errorCues = 0;
      const start = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (this.src.endsWith("/error_001.wav")) window.__errorCues++; return start.call(this); };
      // Nothing here looks at the island, so it is not painted.
      for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    }, [code, pid]);
    await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${relay.address().port}`);
    await page.waitForFunction((code) => window.__emberisle && (!code || window.__emberisle.getState().state), code);
    // Every refusal as it is said: the next redial's "Reconnecting… (try 2)" may replace the line at any moment.
    await page.evaluate(() => {
      window.__said = [];
      window.__emberisle.subscribe((s, was) => { if (s.errorSeq !== was.errorSeq) window.__said.push(s.error); });
    });
    // Sound starts with the page's first real tap, so one goes in the corner of the sea.
    await page.mouse.click(1, 1);
    return page;
  }
  const until = async (page, what, fn, arg) => {
    try { await page.waitForFunction(fn, arg, { timeout: 25_000 }); } catch (cause) {
      const now = await page.evaluate(() => { const s = window.__emberisle.getState(); return { screen: s.screen, error: s.error, code: s.code, seats: s.seats }; });
      throw Error(`${what} never came: ${JSON.stringify({ ...now, asked: net.asked() })}`, { cause });
    }
  };
  // The host's table with two bots and the host ready: Start, Add bot and Remove bot are all live.
  const lobby = async () => {
    const page = await open();
    await page.evaluate(() => window.__emberisle.getState().hostTable("private"));
    await page.getByTestId("add-bot").first().click();
    await until(page, "a bot", () => window.__emberisle.getState().seats.length === 2);
    await page.getByTestId("add-bot").first().click();
    await until(page, "two bots", () => window.__emberisle.getState().seats.length === 3);
    await page.getByRole("button", { name: "Ready", exact: true }).click();
    await page.getByRole("button", { name: "Cancel ready", exact: true }).waitFor();
    return page;
  };
  const drop = async (page) => {
    net.cut();
    await until(page, "the drop", () => /^Reconnecting/.test(window.__emberisle.getState().error ?? ""));
    net.sent = [];
  };
  // Back in the seat, and long enough after it for anything still queued to go out and be answered.
  const back = async (page) => {
    net.down = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await until(page, "the seat", () => window.__emberisle.getState().connectionHealth.status === "Reachable" && !/^Reconnecting/.test(window.__emberisle.getState().error ?? ""));
    await page.waitForTimeout(500);
  };
  // One tap: refused with the line, a new announcement and the error sound.
  const refused = async (page, what, tap) => {
    const was = await page.evaluate(() => ({ said: window.__said.length, cues: window.__errorCues }));
    await tap();
    const said = await page.evaluate((n) => window.__said.slice(n), was.said);
    // The sound queue starts a clip a moment after it is asked for, and never two at once.
    await page.waitForFunction((n) => window.__errorCues > n, was.cues, { timeout: 3000 }).catch(() => {});
    assert.deepEqual({ what, said, cues: await page.evaluate(() => window.__errorCues) }, { what, said: [REFUSED], cues: was.cues + 1 }, `${what} is refused out loud`);
  };
  // The host takes a dropped seat's Ready back by itself, so that is what the table looks like after a drop.
  const unready = (t) => ({ ...t, seats: t.seats.map((s) => (s.bot ? s : { ...s, ready: false })) });
  const look = (page) => page.evaluate(() => { const s = window.__emberisle.getState(); return { screen: s.screen, seats: s.seats, target: s.tableVictoryTarget, tokens: s.tableNumberTokens }; });
  const rename = async (page, name) => {
    await page.getByTestId("rename-seat").click();
    await page.getByTestId("rename-input").fill(name);
    await page.getByTestId("rename-input").press("Enter");
  };
  const LOBBY_TAPS = [
    ["Cancel ready", (page) => page.getByRole("button", { name: "Cancel ready", exact: true }).click()],
    ["Add bot", (page) => page.getByTestId("add-bot").first().click()],
    ["Remove bot", (page) => page.getByTestId("remove-bot").first().click()],
    ["the target", (page) => page.getByRole("radio", { checked: false }).first().click()],
    ["the number tokens", (page) => page.getByTestId("lobby-numbers").click()],
    ["Start", (page) => page.getByRole("button", { name: "Start", exact: true }).click()],
  ];

  const cases = [
    ["waiting room taps while the connection is down", async () => {
      const page = await lobby();
      const before = await look(page);
      await drop(page);
      for (const [what, tap] of LOBBY_TAPS) await refused(page, what, () => tap(page));
      assert.match(await page.getByTestId("lobby-status").textContent(), /^Reconnecting…$/, "the line is on screen");
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      assert.deepEqual(await look(page), unready(before), "the table is as it was");
      await page.getByRole("button", { name: "Ready", exact: true }).click();
      await page.getByRole("button", { name: "Cancel ready", exact: true }).waitFor();
      return page;
    }],
    ["waiting room taps before the host's welcome", async () => {
      const page = await lobby();
      const before = await look(page);
      await drop(page);
      net.held = [];
      net.down = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      for (const end = Date.now() + 10_000; !net.sent.some((m) => m.type === "hello"); await page.waitForTimeout(20)) assert.ok(Date.now() < end, "the rejoin hello goes out");
      for (const [what, tap] of LOBBY_TAPS) await refused(page, what, () => tap(page));
      net.release();
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      assert.deepEqual(await look(page), unready(before), "the table is as it was");
      return page;
    }],
    ["a name changed while the connection is down", async () => {
      const page = await lobby();
      await drop(page);
      const seq = await page.evaluate(() => window.__emberisle.getState().errorSeq);
      await rename(page, "Coral");
      await rename(page, "Marlin");
      assert.equal(await page.evaluate(() => window.__emberisle.getState().errorSeq), seq, "a name is kept, not refused");
      await back(page);
      assert.deepEqual(net.sent.filter((m) => m.type === "rename"), [{ type: "rename", name: "Marlin" }], "the last name goes once");
      assert.deepEqual(net.asked(), ["rename"], "and nothing else");
      assert.equal(await page.getByTestId("rename-seat").textContent(), "Marlin", "the seat list shows it");
      // A second drop has nothing left to send.
      await drop(page);
      await back(page);
      assert.deepEqual(net.asked(), [], "the name does not go again after the next drop");
      assert.equal(await page.evaluate(() => { const s = window.__emberisle.getState(); return s.seats.find((x) => x.id === s.seatId).name; }), "Marlin", "the host kept it");
      return page;
    }],
    ["a name changed back while the connection is down", async () => {
      const page = await lobby();
      const name = await page.getByTestId("rename-seat").textContent();
      await drop(page);
      await rename(page, "Coral");
      await rename(page, name);
      await back(page);
      assert.equal(await page.getByTestId("rename-seat").textContent(), name, "the last choice holds");
      return page;
    }],
    ["a newer name between the welcome and the seat list", async () => {
      const page = await lobby();
      await drop(page);
      await rename(page, "Coral");
      net.held = [];
      net.down = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      for (const end = Date.now() + 10_000; !net.held.some((f) => f.msg.type === "seats"); await page.waitForTimeout(20)) assert.ok(Date.now() < end, "the host answers the rejoin");
      assert.equal(net.held[0].msg.type, "welcome");
      net.held.shift()();
      await until(page, "the welcome", () => !/^Reconnecting/.test(window.__emberisle.getState().error ?? ""));
      await rename(page, "Marlin");
      net.release();
      await page.waitForTimeout(500);
      assert.deepEqual(net.sent.filter((m) => m.type === "rename"), [{ type: "rename", name: "Marlin" }], "the older name does not follow the newer one");
      assert.equal(await page.getByTestId("rename-seat").textContent(), "Marlin", "the newer name holds");
      return page;
    }],
    ["leaving for another table with a name on its way", async () => {
      const page = await lobby();
      const code = await page.evaluate(() => window.__emberisle.getState().code);
      await drop(page);
      await rename(page, "Marlin");
      await page.evaluate(() => window.__emberisle.getState().goTitle());
      net.down = false;
      // The title asks for the open tables on a connection of its own, and hangs up when the table opens. Wait for that one, so the
      // name has both connections to go astray on, however fast the page is.
      for (const end = Date.now() + 20_000; !net.sent.some((m) => m.type === "list"); await page.waitForTimeout(20)) assert.ok(Date.now() < end, "the title asks for the open tables");
      await page.evaluate(() => window.__emberisle.getState().hostTable("private"));
      await until(page, "the other table", (code) => { const s = window.__emberisle.getState(); return s.screen === "lobby" && s.code && s.code !== code && s.seats.length === 1; }, code);
      await page.waitForTimeout(500);
      // The title's connection takes no seat, so it says no "hello". Its own "list" and "leave" are all it may say.
      const seated = net.sent.filter((m) => m.type === "hello").map((m) => net.via.get(m));
      net.sent = net.sent.filter((m) => seated.includes(net.via.get(m)) || !["list", "leave"].includes(m.type));
      assert.deepEqual(net.asked(), [], "the name goes nowhere");
      await page.getByRole("button", { name: "Ready", exact: true }).click();
      await page.getByRole("button", { name: "Cancel ready", exact: true }).waitFor();
      return page;
    }],
    // The host starts no game while a seat is away, so this one is made up: a seat list whose seats have players.
    ["the game started while the name waited", async () => {
      const page = await lobby();
      await drop(page);
      await rename(page, "Marlin");
      net.held = [];
      net.down = false;
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      for (const end = Date.now() + 10_000; net.held.length < 3; await page.waitForTimeout(20)) assert.ok(Date.now() < end, "the host answers the rejoin");
      // Start as the host's own seat, straight on the wire, before the page hears it is back.
      const [pair] = net.socks;
      for (const type of ["ready", "start"]) pair.host.send(JSON.stringify({ type, value: true }));
      for (const end = Date.now() + 10_000; !net.held.some((f) => f.msg.type === "state"); await page.waitForTimeout(20)) assert.ok(Date.now() < end, "the game starts");
      // Without the lists from before the start, this is what a rejoin into a game brings.
      net.held = net.held.filter((f) => !f.msg.seats?.some((s) => !s.player));
      net.release();
      await until(page, "the game", () => window.__emberisle.getState().screen === "play");
      await page.waitForTimeout(500);
      assert.deepEqual(net.asked(), [], "the name is not sent into a game");
      assert.equal(await page.evaluate(() => window.__emberisle.getState().error), null, "and nothing is refused");
      return page;
    }],
    ["a guest after the game", async () => {
      const page = await open("VAAA", "p1");
      await page.getByTestId("win-want").waitFor();
      await drop(page);
      await refused(page, "I'll play again", () => page.getByTestId("win-want").click());
      await refused(page, "the GG sound", () => page.getByTestId("win-react").click());
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      return page;
    }],
    ["the host after the game", async () => {
      const page = await open("VBBB", "p0");
      await page.getByTestId("win-again").waitFor();
      await drop(page);
      await refused(page, "the next target", () => page.getByRole("radio", { checked: false }).first().click());
      await refused(page, "Play again", () => page.getByTestId("win-again").click());
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      assert.equal(await page.evaluate(() => window.__emberisle.getState().state.phase), "over", "no new game started");
      return page;
    }],
    ["needs and stickers in a game", async () => {
      const page = await open("GAAA", "p0");
      await drop(page);
      await refused(page, "needs", () => page.evaluate(() => window.__emberisle.getState().net.need(["ore"])));
      await refused(page, "a sticker", () => page.evaluate(() => window.__emberisle.getState().sendReact("wave")));
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      return page;
    }],
  ];

  const failed = [];
  for (const [name, play] of cases) {
    if (process.env.RECONNECT_TAPS_ONLY && !name.includes(process.env.RECONNECT_TAPS_ONLY)) continue;
    Object.assign(net, { sent: [], down: false, held: null });
    try {
      await play();
      console.log(`ok   ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`FAIL ${name}: ${e.message.replace(/\s+/g, " ").slice(0, 600)} ${JSON.stringify({ asked: net.asked() })}`);
    }
    for (const context of browser.contexts()) await context.close();
  }
  assert.deepEqual(pageErrors, [], "no page errors");
  assert.deepEqual(failed, [], "every case passes");
  console.log("reconnect-taps-prove: PASS");
} finally {
  await browser?.close();
  await vite?.close();
  relay?.close();
  // The host may still be saving a room: let it exit before the exit handler removes its directory.
  if (host.exitCode === null) { host.kill(); await once(host, "exit"); }
}
process.exit(0);
