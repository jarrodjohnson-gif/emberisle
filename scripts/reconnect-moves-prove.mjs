// #3122: a move, a counter-offer or a more-time vote tapped while the connection is down must never be lost without a word,
// and never be sent later. The real page plays through server/host.mjs behind a relay that can cut the connection, keep it
// cut, and hold back either direction. `net.sent` is every message the page put on the wire.
//   1. Every kind of move, tapped after a drop: the "Reconnecting…" line and the error sound once, nothing sent once the
//      seat is back, what was picked still picked, and the next tap plays it.
//   2. The same before the host's welcome, and between the welcome and its first state.
//   3. A counter-offer (make, take back, answer) and a more-time vote (ask, answer). The page hides these the moment it knows
//      it is down, so they need a socket that is closing but has not said so.
//   4. No line for a tap held behind a move on its way (#3083), nor for the rest of a split bank trade.
//   5. A build and a spot picked before the drop are dropped when the table is on a later turn.
// RECONNECT_MOVES_ONLY=<text> runs the cases whose name holds it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import WebSocket, { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { legalRoads, legalSettle, stealTargets } from "../src/lib/game/rules.ts";
import { PROTO, TABLE_CAPS } from "../src/lib/net/proto.ts";
import { chromium } from "./proof-browser.mjs";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-reconnect-moves-"));
const REFUSED = "Reconnecting…";
const GOODS = ["timber", "clay", "wool", "grain", "ore"];

// A saved three-person table in `phase`, p0 to move, with an outpost of p0's on a vertex with three paths.
function table(code, phase, change = () => {}) {
  const game = createGame({ humans: [{ name: "Ember" }, { name: "Joshua" }, { name: "Dune" }], bots: 0, seed: 14, wayfarerMode: "on" });
  Object.assign(game, { phase, rollOff: null, current: "p0", turn: 5, log: [] });
  for (const p of game.players) for (const r of GOODS) p.resources[r] = 2;
  if (phase !== "setupSettle") game.vertices.find((v) => game.edges.filter((e) => e.va === v.id || e.vb === v.id).length === 3).building = { playerId: "p0", kind: "outpost" };
  change(game);
  const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now(), wayfarerMode: "on" }));
  return game;
}
const hold = (kind) => (g) => { g.players[0].hidden[kind] = 1; };
// p1 and p2 both stand on one hex that the wayfarer is not on, so a move there asks whom to take from.
let crowd;
const crowded = (g) => {
  crowd = g.hexes.find((h) => {
    if (h.id === g.robberHex) return false;
    const spots = g.vertices.filter((v) => v.hexes.includes(h.id));
    if (spots.length < 6 || spots.some((v) => v.building)) return false;
    spots[0].building = { playerId: "p1", kind: "outpost" };
    spots[5].building = { playerId: "p2", kind: "outpost" };
    if (stealTargets(g, h.id, "p0").length === 2) return true;
    spots[0].building = spots[5].building = null;
    return false;
  }).id;
};
table("RAAA", "roll");
table("RBBB", "roll");
table("RCCC", "roll");
table("EAAA", "main");
const board = table("BAAA", "main");
table("LAAA", "main");
table("CAAA", "main");
table("TAAA", "main", (g) => { g.players[0].resources.timber = 4; g.players[0].resources.ore = 0; });
table("TBBB", "main", (g) => { g.players[0].resources.timber = 8; });
table("FAAA", "main", hold("plenty"));
table("FBBB", "main", hold("monopoly"));
table("FCCC", "main", hold("road"));
table("FDDD", "main", (g) => { hold("knight")(g); crowded(g); });
table("WAAA", "robber", crowded);
table("DAAA", "discard", (g) => { for (const r of GOODS) g.players[0].resources[r] = 0; g.players[0].resources.grain = 8; g.discardNeeded = { p0: 4 }; });
const setup = table("SAAA", "setupSettle");
table("KAAA", "main", (g) => { g.current = "p1"; });
table("KBBB", "main");
table("VAAA", "main");
table("VBBB", "main");
table("HAAA", "main");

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

  // `down`: every connection is cut and every new one is refused. A direction held back keeps its frames, in order.
  const net = { sent: [], down: false, held: { up: null, down: null }, socks: new Set() };
  net.cut = () => { net.down = true; net.held = { up: null, down: null }; for (const pair of net.socks) { pair.page.terminate(); pair.host.terminate(); } };
  net.hold = (way) => (net.held[way] = []);
  net.release = (way) => { const queue = net.held[way]; net.held[way] = null; queue?.forEach((go) => go()); };
  net.asked = () => net.sent.map((m) => m.type).filter((t) => t !== "healthPing" && t !== "hello");
  relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  relay.on("connection", (page) => {
    if (net.down) return page.terminate();
    const pair = { page, host: new WebSocket(`ws://127.0.0.1:${hostPort}`) };
    net.socks.add(pair);
    const ready = once(pair.host, "open").catch(() => {});
    page.on("message", async (raw) => {
      net.sent.push(JSON.parse(String(raw)));
      await ready;
      const go = () => pair.host.readyState === 1 && pair.host.send(String(raw));
      if (net.held.up) net.held.up.push(go); else go();
    });
    pair.host.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      const go = () => page.readyState === 1 && page.send(JSON.stringify(msg));
      if (net.held.down) net.held.down.push(Object.assign(go, { msg })); else go();
    });
    const end = () => { net.socks.delete(pair); page.close(); pair.host.close(); };
    page.on("close", end); pair.host.on("close", end);
    page.on("error", () => {}); pair.host.on("error", () => {});
  });

  const port = Number(process.env.VITE_PORT) || 18788;
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch();
  const pageErrors = [];

  // The page in p0's seat at a saved table.
  async function open(code) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.addInitScript((code) => {
      if (!sessionStorage.getItem("seated")) {
        sessionStorage.setItem("seated", "1");
        localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: `${code}-p0` }));
        localStorage.setItem("emberisle-seat-live", code);
        localStorage.setItem("emberisle-chat-open", "0");
      }
      // A socket that is closing but has not said so yet.
      const real = Object.getOwnPropertyDescriptor(WebSocket.prototype, "readyState").get;
      Object.defineProperty(WebSocket.prototype, "readyState", { get() { return window.__closing ? 2 : real.call(this); } });
      // The error cue, as it is played (src/lib/sound.ts `ui_error`).
      window.__errorCues = 0;
      const start = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (this.src.endsWith("/error_001.wav")) window.__errorCues++; return start.call(this); };
      // Nothing here looks at the island, so it is not painted.
      for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    }, code);
    await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${relay.address().port}`);
    await page.waitForFunction(() => window.__emberisle?.getState().state && window.__emberisle.getState().localId === "p0", null, { timeout: 30_000 });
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
    try { await page.waitForFunction(fn, arg, { timeout: 10_000 }); } catch (cause) {
      const now = await page.evaluate(() => { const s = window.__emberisle.getState(); return { phase: s.state?.phase, current: s.state?.current, error: s.error, offer: s.offer, counters: s.counters }; });
      throw Error(`${what} never came: ${JSON.stringify({ ...now, asked: net.asked() })}`, { cause });
    }
  };
  const wait = async (what, fn) => { for (const end = Date.now() + 10_000; !fn(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw Error(`${what} never came: ${JSON.stringify(net.asked())}`); };
  const store = (page, fn, arg) => page.evaluate(fn, arg);
  const seq = (page) => store(page, () => window.__emberisle.getState().errorSeq);
  const drop = async (page) => {
    net.cut();
    await until(page, "the drop", () => /^Reconnecting/.test(window.__emberisle.getState().error ?? ""));
    net.sent = [];
  };
  const dial = async (page) => { net.down = false; await store(page, () => window.dispatchEvent(new Event("online"))); };
  // Back in the seat, and long enough after it for anything still queued to go out and be answered.
  const back = async (page) => {
    const n = await store(page, () => window.__emberisle.getState().synced);
    await dial(page);
    await until(page, "the seat", (n) => window.__emberisle.getState().synced > n, n);
    await page.waitForTimeout(400);
  };
  // One tap: refused with the line and the error sound, each once.
  const refused = async (page, what, tap) => {
    const was = await store(page, () => ({ said: window.__said.length, cues: window.__errorCues }));
    await tap();
    // The sound queue starts a clip a moment after it is asked for, and never two at once.
    await page.waitForFunction((n) => window.__errorCues > n, was.cues, { timeout: 3000 }).catch(() => {});
    const now = await store(page, (n) => ({ said: window.__said.slice(n), cues: window.__errorCues }), was.said);
    assert.deepEqual({ what, ...now }, { what, said: [REFUSED], cues: was.cues + 1 }, `${what} is refused once, out loud`);
  };
  const closing = (page, on) => store(page, (on) => { window.__closing = on; }, on);
  // The whole of row 1: refused while down, still picked, not sent later, and the next tap plays.
  const lost = async (page, what, tap, sent, picked = async () => {}, again = tap) => {
    await picked("before the drop");
    await drop(page);
    await refused(page, what, tap);
    await picked("after the refusal");
    await back(page);
    assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
    await picked("once the seat is back");
    const was = await seq(page);
    await again();
    await wait(`${what} on the wire`, () => net.asked().length);
    await page.waitForTimeout(400);
    assert.deepEqual({ asked: net.asked(), errors: (await seq(page)) - was }, { asked: [sent], errors: 0 }, "the next tap plays it, once");
  };
  // Another player, straight to the host.
  const other = async (code, pid) => {
    const ws = new WebSocket(`ws://127.0.0.1:${hostPort}`);
    const seat = { stamp: null, turn: null, offer: null, ext: null };
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.actionStamp) seat.stamp = m.actionStamp;
      if (m.type === "state") seat.turn = m.game.current;
      if (m.type === "tradeOffer") seat.offer = m.tradeId;
      if (m.type === "turnExtension" || m.turnExtension) seat.ext = m.turnExtension ?? m;
    });
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "hello", proto: PROTO, caps: TABLE_CAPS, code, secret: `${code}-${pid}` }));
    await wait(`${pid}'s seat`, () => seat.stamp);
    return { seat, act: (msg) => ws.send(JSON.stringify({ ...msg, ...seat.stamp, cid: `${pid}-${Math.random()}` })) };
  };
  const button = (page, name) => page.getByRole("button", { name, exact: true });
  const place = (page) => page.getByTestId("place-chip").click();
  // The board is a canvas, so a picked spot goes in where the board hands it over; Place is the real button. As the board
  // mounts it clears a spot, so the board comes first.
  const spot = async (page, kind, id, mode) => {
    await page.waitForFunction(() => window.__isle);
    if (mode) await store(page, (mode) => window.__emberisle.getState().setBuildMode(mode), mode);
    await store(page, ([kind, id]) => window.__emberisle.getState().setPendingPlace({ kind, id }), [kind, id]);
    await page.getByTestId("place-chip").waitFor();
  };
  const spotStays = (page, id) => async (when) => { await page.waitForTimeout(100); assert.equal(await store(page, () => window.__emberisle.getState().pendingPlace?.id), id, `the spot is still picked ${when}`); };
  const text = (locator, want) => async (when) => assert.equal(await locator.textContent(), want, `still picked ${when}`);
  const fortune = async (page) => { await page.getByTestId("fortunes-button").click(); await page.getByTestId("fortune-tray").waitFor(); };
  const stealBar = (page) => page.getByRole("group", { name: "The wayfarer takes a card" });

  const cases = [
    ["Roll", "RAAA", async (page) => lost(page, "Roll", () => button(page, "Roll").click(), "roll")],
    ["End turn", "EAAA", async (page) => lost(page, "End turn", () => button(page, "End turn").click(), "pass")],
    ["a build", "BAAA", async (page) => {
      const edge = legalRoads(board, "p0", false)[0];
      await spot(page, "edge", edge, "path");
      await lost(page, "the path", () => place(page), "place", spotStays(page, edge));
      assert.equal(await store(page, (edge) => window.__emberisle.getState().state.edges.find((e) => e.id === edge).path, edge), "p0");
      assert.equal(await store(page, () => window.__emberisle.getState().pendingPlace), null, "the spot is no longer picked");
    }],
    ["a setup outpost", "SAAA", async (page) => {
      const vertex = legalSettle(setup, "p0", true)[0];
      await spot(page, "vertex", vertex);
      await lost(page, "the outpost", () => place(page), "place", spotStays(page, vertex));
    }],
    ["buying a fortune", "CAAA", async (page) => {
      const buy = async () => { await page.getByTestId("build-open").click(); await page.getByTestId("build-card").click(); };
      await lost(page, "the fortune", buy, "buy");
    }],
    ["a bank trade", "TAAA", async (page) => {
      await button(page, "Trade").click();
      for (let i = 0; i < 4; i++) await page.getByTestId("trade-give-timber").locator(".trade-add").click();
      await page.getByTestId("trade-want-ore").locator(".trade-add").click();
      const goods = await page.getByTestId("trade-player-preview").textContent();
      assert.match(goods, /4.*1/);
      await lost(page, "the bank trade", () => button(page, "Bank 4:1").click(), "tradeBank", text(page.getByTestId("trade-player-preview"), goods));
      assert.equal(await store(page, () => window.__emberisle.getState().state.players[0].resources.ore), 1);
    }],
    ["a fortune: Plenty", "FAAA", async (page) => {
      await fortune(page);
      await page.getByTestId("plenty-chip-ore").click();
      await page.getByTestId("plenty-chip-grain").click();
      await lost(page, "Plenty", () => page.getByTestId("fortune-play-plenty").click(), "play", text(page.getByTestId("plenty-picks"), await page.getByTestId("plenty-picks").textContent()));
    }],
    ["a fortune: Monopoly", "FBBB", async (page) => {
      await fortune(page);
      await page.getByTestId("monopoly-chip-ore").click();
      await lost(page, "Monopoly", () => page.getByTestId("fortune-play-monopoly").click(), "play", text(page.getByTestId("monopoly-pick"), await page.getByTestId("monopoly-pick").textContent()));
    }],
    ["a fortune: two paths", "FCCC", async (page) => {
      await store(page, () => window.__emberisle.getState().setBuildMode("roadCard"));
      const next = () => store(page, () => window.__emberisle.getState().highlights().edges[0]);
      const first = await next();
      await spot(page, "edge", first);
      await place(page);
      const second = await next();
      await spot(page, "edge", second);
      const stays = spotStays(page, second);
      await lost(page, "the paths", () => place(page), "play", async (when) => {
        await stays(when);
        assert.deepEqual(await store(page, () => window.__emberisle.getState().roadPicks), [first], `the first path is still picked ${when}`);
      });
    }],
    ["a fortune: the wayfarer, and whom to take from", "FDDD", async (page) => {
      await store(page, () => window.__emberisle.getState().setBuildMode("knight"));
      await spot(page, "hex", crowd);
      await place(page);
      await lost(page, "the wayfarer", () => stealBar(page).getByRole("button").first().click(), "play", async (when) => assert.equal(await stealBar(page).getByRole("button").count(), 2, `both players are still offered ${when}`));
      await stealBar(page).waitFor({ state: "detached" });
    }],
    ["the wayfarer after a seven", "WAAA", async (page) => {
      const quiet = await store(page, () => { const s = window.__emberisle.getState(); return s.legal.wayfarer.find((h) => !s.legal.steal[h]?.length); });
      await spot(page, "hex", quiet);
      await lost(page, "the wayfarer", () => place(page), "rob", spotStays(page, quiet));
    }],
    ["a discard", "DAAA", async (page) => {
      for (let i = 0; i < 4; i++) await page.getByTestId("discard-grain").click();
      await lost(page, "the discard", () => button(page, "Discard 4").click(), "discard", text(page.getByTestId("discard-back-grain"), "−4"));
      assert.equal(await store(page, () => window.__emberisle.getState().state.players[0].resources.grain), 4);
    }],
    ["before the welcome, and before the first state", "RBBB", async (page) => {
      await drop(page);
      net.hold("down");
      await dial(page);
      await wait("the host's answer", () => net.held.down?.some((f) => f.msg.type === "state"));
      await refused(page, "Roll before the welcome", () => button(page, "Roll").click());
      assert.equal(net.held.down[0].msg.type, "welcome");
      net.held.down.shift()();
      await until(page, "the welcome", () => window.__emberisle.getState().resync);
      await refused(page, "Roll before the first state", () => button(page, "Roll").click());
      net.release("down");
      await until(page, "the state", () => !window.__emberisle.getState().resync);
      await page.waitForTimeout(400);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      assert.equal(await store(page, () => window.__emberisle.getState().error), null, "the line goes with the first state");
    }],
    ["a later turn drops the picked spot", "LAAA", async (page) => {
      const edge = legalRoads(board, "p0", false)[0];
      await spot(page, "edge", edge, "path");
      await drop(page);
      await refused(page, "the path", () => place(page));
      net.hold("down");
      await dial(page);
      await wait("the state", () => net.held.down?.some((f) => f.msg.type === "state"));
      // The host's own state, moved on to p0's next main phase, so no round of dice is needed.
      for (const { msg } of net.held.down) if (msg.type === "state") Object.assign(msg.game, { seq: msg.game.seq + 9, turn: msg.game.turn + 3 });
      net.release("down");
      await until(page, "the later turn", () => window.__emberisle.getState().state.turn === 8);
      assert.deepEqual(await store(page, () => { const s = window.__emberisle.getState(); return [s.pendingPlace, s.buildMode]; }), [null, "none"], "last turn's pick is gone");
      assert.deepEqual(net.asked(), [], "nothing is sent");
    }],
    ["the rest of a split bank trade", "TBBB", async (page) => {
      const was = await seq(page);
      net.hold("down");
      await store(page, () => window.__emberisle.getState().bankTrades([{ type: "bankTrade", give: "timber", want: "ore", count: 1 }, { type: "bankTrade", give: "timber", want: "grain", count: 1 }]));
      await wait("the answer", () => net.held.down?.some((f) => f.msg.type === "state"));
      await closing(page, true);
      net.release("down");
      await until(page, "the first trade", () => window.__emberisle.getState().state.players[0].resources.ore === 3);
      await page.waitForTimeout(200);
      assert.deepEqual({ errors: (await seq(page)) - was, asked: net.asked() }, { errors: 0, asked: ["tradeBank"] }, "the page's own second trade says nothing");
    }],
    ["a tap held behind a move on its way", "HAAA", async (page) => {
      const was = await seq(page);
      net.hold("up");
      await button(page, "End turn").click();
      await wait("End turn on the wire", () => net.asked().length);
      await button(page, "End turn").click();
      await closing(page, true);
      await button(page, "End turn").click();
      await page.waitForTimeout(200);
      assert.deepEqual({ errors: (await seq(page)) - was, asked: net.asked() }, { errors: 0, asked: ["pass"] }, "held taps say nothing");
      await closing(page, false);
      net.release("up");
      await until(page, "the next turn", () => window.__emberisle.getState().state.current === "p1");
    }],
    ["a counter-offer: make and take back", "KAAA", async (page) => {
      const p1 = await other("KAAA", "p1");
      p1.act({ type: "tradeAsk", give: { ore: 1 }, want: { timber: 1 } });
      await page.getByTestId("trade-counter").click();
      const sheet = page.getByTestId("counter-panel"), goods = page.getByTestId("counter-preview");
      await sheet.waitFor();
      await page.getByTestId("trade-give-timber").locator(".trade-add").click();
      const picked = await goods.textContent();
      await closing(page, true);
      await refused(page, "the counter", () => button(page, "Send counter").click());
      assert.equal(await goods.textContent(), picked, "the goods are still chosen after the refusal");
      // Now the page hears of the drop. The offer goes, and the sheet with it, until the host sends the offer again.
      await closing(page, false);
      await drop(page);
      await sheet.waitFor({ state: "detached" });
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      await page.getByTestId("trade-counter").click();
      assert.equal(await goods.textContent(), picked, "the goods are still chosen once the seat is back");
      // Closing the sheet by hand gives them up.
      await button(page, "Close").click();
      await page.getByTestId("trade-counter").click();
      assert.notEqual(await goods.textContent(), picked, "a sheet closed by hand starts again from the offer");
      await page.getByTestId("trade-give-timber").locator(".trade-add").click();
      await button(page, "Send counter").click();
      const takeBack = page.getByTestId("trade-take-back");
      await takeBack.waitFor();
      await sheet.waitFor({ state: "detached" });
      await closing(page, true);
      await refused(page, "Take back", () => takeBack.click());
      await closing(page, false);
      await takeBack.click();
      await takeBack.waitFor({ state: "detached" });
      assert.deepEqual(net.asked(), ["tradeCounter", "tradeCounterCancel"], "each goes once");
    }],
    ["a counter-offer: answer", "KBBB", async (page) => {
      const p1 = await other("KBBB", "p1");
      await store(page, () => window.__emberisle.getState().askTable({ timber: 1 }, { ore: 1 }));
      await wait("the offer", () => p1.seat.offer);
      p1.act({ type: "tradeCounter", tradeId: p1.seat.offer, give: { timber: 2 }, want: { ore: 1 } });
      const yes = page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true });
      await yes.waitFor();
      net.sent = [];
      await closing(page, true);
      await refused(page, "Yes", () => yes.click());
      await refused(page, "No", () => page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }).click());
      await closing(page, false);
      await yes.click();
      await until(page, "the deal", () => window.__emberisle.getState().state.players[0].resources.ore === 3);
      assert.deepEqual(net.asked(), ["tradeCounterAnswer"], "the answer goes once");
    }],
    ["more time: ask", "VAAA", async (page) => {
      await other("VAAA", "p1");
      const ask = page.getByTestId("turn-extension-ask");
      await ask.waitFor();
      await closing(page, true);
      await refused(page, "the request", () => ask.click());
      await closing(page, false);
      await drop(page);
      await back(page);
      assert.deepEqual(net.asked(), [], "nothing is sent once the seat is back");
      await ask.click();
      await page.getByTestId("turn-extension-vote").waitFor();
      assert.deepEqual(net.asked(), ["turnExtensionAsk"], "the request goes once");
    }],
    ["more time: vote", "VBBB", async (page) => {
      const p1 = await other("VBBB", "p1");
      await other("VBBB", "p2");
      await button(page, "End turn").click();
      await until(page, "p1's turn", () => window.__emberisle.getState().state.current === "p1");
      await wait("p1's clock", () => p1.seat.turn === "p1" && p1.seat.ext?.target === "p1" && p1.seat.ext.key);
      p1.act({ type: "turnExtensionAsk", target: "p1", key: p1.seat.ext.key });
      const vote = page.getByTestId("turn-extension-vote"), yes = vote.getByRole("button", { name: "Yes, more time" });
      await yes.waitFor();
      net.sent = [];
      await closing(page, true);
      await refused(page, "Yes", () => yes.click());
      await refused(page, "No", () => vote.getByRole("button", { name: "No", exact: true }).click());
      await closing(page, false);
      await yes.click();
      await until(page, "the vote", () => !document.querySelector('[data-testid="turn-extension-vote"] button'));
      assert.deepEqual(net.asked(), ["turnExtensionAnswer"], "the vote goes once");
    }],
  ];

  const failed = [];
  for (const [name, code, play] of cases) {
    if (process.env.RECONNECT_MOVES_ONLY && !name.includes(process.env.RECONNECT_MOVES_ONLY)) continue;
    Object.assign(net, { sent: [], down: false, held: { up: null, down: null } });
    try {
      const page = await open(code);
      net.sent = [];
      await play(page);
      console.log(`ok   ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`FAIL ${name}: ${e.message.replace(/\s+/g, " ").slice(0, 600)} ${JSON.stringify({ asked: net.asked() })}`);
    }
    for (const context of browser.contexts()) await context.close();
  }
  assert.deepEqual(pageErrors, [], "no page errors");
  assert.deepEqual(failed, [], "every case passes");
  console.log("reconnect-moves-prove: PASS");
} finally {
  await browser?.close();
  await vite?.close();
  relay?.close();
  // The host may still be saving a room: let it exit before the exit handler removes its directory.
  if (host.exitCode === null) { host.kill(); await once(host, "exit"); }
}
process.exit(0);
