// #3087: online, a trade offer that does not go through must not lose the goods that were picked.
// The real page plays through server/host.mjs behind a relay that can cut the connection and hold either direction back.
//   1. Asked while the connection is down, or lost on its way: the goods are still chosen, and one more press after the
//      reconnect puts the offer to the table.
//   2. Refused because the table changed: the sheet is back with the goods the player still holds.
//   3. The turn ends while the offer is on its way: the sheet stays closed, and a refusal of something
//      else on the player's next turn does not bring the old goods back.
//   4. The offer reached the host but its answer was lost: the sheet closes again, and the host is asked once.
//   5. After an accepted, a declined and a withdrawn offer the next sheet starts empty.
//   6. An answer or a withdrawal that cannot be sent is refused out loud, and the next press works.
//   7. Practice: a refused offer leaves the sheet as it was.
// TRADE_KEEP_ONLY=<text> runs the cases whose name holds it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import WebSocket, { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { bagText } from "../src/lib/game/trade.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { chromium } from "./proof-browser.mjs";

const GOODS = ["timber", "clay", "wool", "grain", "ore"];
const REFUSED = "Reconnecting…";
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-trade-keep-"));

// A saved three-person table in p0's main phase. p0 holds three timber, p1 and p2 two of everything.
function table(code, current = "p0") {
  const game = createGame({ humans: [{ name: "Ember" }, { name: "Joshua" }, { name: "Dune" }], bots: 0, seed: 14, wayfarerMode: "on" });
  Object.assign(game, { phase: "main", rollOff: null, current, turn: 5, log: [] });
  for (const p of game.players) for (const r of GOODS) p.resources[r] = p.id === "p0" ? 0 : 2;
  game.players[0].resources.timber = 3;
  game.players[0].resources.wool = 1;
  const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now(), wayfarerMode: "on" }));
}
for (const code of ["AAAA", "BBBB", "CCCC", "DDDD", "EEEE", "FFFF", "GGGG", "HHHH", "MMMM", "NNNN"]) table(code);
table("KKKK", "p1");

const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" },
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
  // `reached` is every trade message handed to the host, and `stamp` and `state` are the newest the host gave the page.
  const net = { reached: [], stamp: null, state: null, down: false, held: { up: null, down: null }, socks: new Set() };
  net.cut = () => { net.down = true; net.held = { up: null, down: null }; for (const pair of net.socks) { pair.page.terminate(); pair.host.terminate(); } };
  net.hold = (way) => (net.held[way] = []);
  net.release = (way) => { const queue = net.held[way]; net.held[way] = null; queue?.forEach((go) => go()); };
  relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  relay.on("connection", (page) => {
    if (net.down) return page.terminate();
    const pair = { page, host: new WebSocket(`ws://127.0.0.1:${hostPort}`) };
    net.socks.add(pair);
    const ready = once(pair.host, "open").catch(() => {});
    page.on("message", async (raw) => {
      await ready;
      const msg = JSON.parse(String(raw));
      const go = () => {
        if (pair.host.readyState !== 1) return;
        if (msg.type.startsWith("trade")) net.reached.push(msg.type);
        pair.host.send(String(raw));
      };
      if (net.held.up) net.held.up.push(go); else go();
    });
    pair.host.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.actionStamp) net.stamp = msg.actionStamp;
      if (msg.type === "state") net.state = msg;
      const go = () => page.readyState === 1 && page.send(String(raw));
      if (net.held.down) net.held.down.push(go); else go();
    });
    const end = () => { net.socks.delete(pair); page.close(); pair.host.close(); };
    page.on("close", end); pair.host.on("close", end);
    page.on("error", () => {}); pair.host.on("error", () => {});
  });

  const port = Number(process.env.VITE_PORT) || 18787;
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch();
  const pageErrors = [];

  // The page in p0's seat at a saved table, or on the title.
  async function open(code) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.addInitScript((code) => {
      if (code && !sessionStorage.getItem("seated")) {
        sessionStorage.setItem("seated", "1");
        localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: `${code}-p0` }));
        localStorage.setItem("emberisle-seat-live", code);
        localStorage.setItem("emberisle-chat-open", "0");
      }
      // A socket that is closing but has not said so yet: the only time an offer is on screen and an answer cannot be sent.
      const real = Object.getOwnPropertyDescriptor(WebSocket.prototype, "readyState").get;
      Object.defineProperty(WebSocket.prototype, "readyState", { get() { return window.__closing ? 2 : real.call(this); } });
      // Nothing here looks at the island, so it is not painted.
      for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    }, code);
    await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${relay.address().port}`);
    await page.waitForFunction((code) => window.__emberisle && (!code || window.__emberisle.getState().state), code);
    // Every refusal as it is said: the next redial's "Reconnecting… (try 2)" may replace the line at any moment.
    await page.evaluate(() => {
      window.__said = [];
      window.__emberisle.subscribe((s, was) => { if (s.errorSeq !== was.errorSeq) window.__said.push(s.error); });
    });
    return page;
  }
  const until = async (page, what, fn, arg) => {
    try { await page.waitForFunction(fn, arg, { timeout: 10_000 }); } catch (cause) {
      const now = await page.evaluate(() => { const s = window.__emberisle.getState(); return { current: s.state?.current, error: s.error, open: s.tradeOpen, offer: s.offer }; });
      throw Error(`${what} never came: ${JSON.stringify({ ...now, reached: net.reached })}`, { cause });
    }
  };
  const wait = async (what, fn) => { for (const end = Date.now() + 10_000; !fn(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw Error(`${what} never came: ${JSON.stringify(net.reached)}`); };
  // Another player, straight to the host.
  const other = async (code, pid) => {
    const ws = new WebSocket(`ws://127.0.0.1:${hostPort}`);
    const seat = { stamp: null, offer: null };
    ws.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      if (m.actionStamp) seat.stamp = m.actionStamp;
      if (m.type === "tradeOffer") seat.offer = m.tradeId;
      if (m.type === "tradeClosed") seat.offer = null;
    });
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "hello", proto: PROTO, caps: [], code, secret: `${code}-${pid}` }));
    await wait(`${pid}'s seat`, () => seat.stamp);
    const act = (msg) => ws.send(JSON.stringify({ ...msg, ...seat.stamp, cid: `${pid}-${Math.random()}` }));
    return { seat, act, answer: async (yes) => { await wait("the offer", () => seat.offer); act({ type: "tradeAnswer", tradeId: seat.offer, yes }); } };
  };
  const sheet = (page) => page.getByTestId("trade-panel");
  const openSheet = async (page) => {
    await page.getByRole("button", { name: "Trade", exact: true }).click();
    await sheet(page).waitFor();
  };
  const goods = (page) => page.getByTestId("trade-player-preview").textContent();
  const EMPTY = "Pick what to give and what to get.";
  const picked = (n) => `Give ${bagText({ timber: n })} · Get ${bagText({ ore: 1 })}`;
  const pick = async (page, give = 2, open = openSheet) => {
    await open(page);
    assert.equal(await goods(page), EMPTY, "a new sheet starts empty");
    for (let i = 0; i < give; i++) await page.getByTestId("trade-give-timber").locator(".trade-add").click();
    await page.getByTestId("trade-want-ore").locator(".trade-add").click();
  };
  const ask = (page) => page.getByRole("button", { name: "Ask the table", exact: true }).click();
  const mine = (page) => until(page, "the offer", () => window.__emberisle.getState().offer?.from === "p0");
  const closed = async (page, why) => { await page.waitForTimeout(400); assert.equal(await sheet(page).count(), 0, why); };
  const kept = async (page, text = picked(2)) => { await sheet(page).waitFor({ timeout: 5000 }); assert.equal(await goods(page), text, "the goods are still chosen"); };
  const drop = async (page) => { net.cut(); await until(page, "the drop", () => /^Reconnecting/.test(window.__emberisle.getState().error ?? "")); };
  const back = async (page) => {
    const n = await page.evaluate(() => window.__emberisle.getState().synced);
    net.down = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await until(page, "the seat", (n) => window.__emberisle.getState().synced > n, n);
  };
  const says = async (page, what, press) => {
    const said = await page.evaluate(() => window.__said.length);
    await press();
    assert.deepEqual(await page.evaluate((n) => window.__said.slice(n), said), [REFUSED], `${what} is refused once, out loud`);
  };

  const cases = [
    ["asked while the connection is down", "AAAA", async (page) => {
      await pick(page);
      await drop(page);
      await says(page, "the offer", () => ask(page));
      await kept(page);
      await back(page);
      await kept(page);
      await ask(page);
      await mine(page);
      await closed(page, "the offer is out");
      assert.deepEqual(net.reached, ["tradeAsk"], "the host is asked once");
    }],
    ["lost on its way", "BBBB", async (page) => {
      await pick(page);
      net.hold("up");
      await ask(page);
      await wait("the offer on the wire", () => net.held.up.length);
      await closed(page, "the sheet closes as the offer goes out");
      await drop(page);
      await kept(page);
      await back(page);
      await page.waitForTimeout(400);
      await kept(page);
      assert.deepEqual(net.reached, [], "the lost offer is not replayed");
      await ask(page);
      await mine(page);
      await closed(page, "the offer is out");
    }],
    // The first offer is taken while a second one is on its way: that deal leaves one timber of the three.
    ["refused because the table changed", "CCCC", async (page) => {
      const p1 = await other("CCCC", "p1");
      await pick(page);
      await ask(page);
      await mine(page);
      // Its card has taken the Trade button's place, so the sheet opens as the player's own menu opens it.
      await pick(page, 2, () => page.evaluate(() => window.__emberisle.getState().setTradeOpen(true)));
      net.hold("up");
      await ask(page);
      await wait("the second offer on the wire", () => net.held.up.length);
      await p1.answer(true);
      await until(page, "the deal", () => window.__emberisle.getState().state.players[0].resources.timber === 1);
      net.release("up");
      await kept(page, picked(1));
      await ask(page);
      await mine(page);
      await closed(page, "the offer is out");
    }],
    ["the turn ends while the offer is on its way", "DDDD", async (page) => {
      await pick(page);
      net.hold("up");
      await ask(page);
      await wait("the offer on the wire", () => net.held.up.length);
      [...net.socks][0].host.send(JSON.stringify({ type: "pass", ...net.stamp, cid: "pass" }));
      await until(page, "the next turn", () => window.__emberisle.getState().state.current === "p1");
      net.release("up");
      await until(page, "the refusal", () => window.__emberisle.getState().errorSeq > 0);
      await closed(page, "the sheet stays closed");
    }],
    // The next turn comes from the relay, not from a round of dice: the host's own last state, moved on to p0's next main phase.
    ["another refusal on the next turn", "NNNN", async (page) => {
      await pick(page);
      net.hold("up");
      await ask(page);
      await wait("the offer on the wire", () => net.held.up.length);
      const [pair] = net.socks;
      pair.host.send(JSON.stringify({ type: "pass", ...net.stamp, cid: "pass" }));
      await until(page, "p1's turn", () => window.__emberisle.getState().state.current === "p1");
      net.release("up");
      await until(page, "the refusal", () => window.__emberisle.getState().errorSeq > 0);
      const { game } = net.state;
      pair.page.send(JSON.stringify({ ...net.state, game: { ...game, seq: game.seq + 9, turn: game.turn + 1, current: "p0", phase: "main" } }));
      await until(page, "p0's next turn", (turn) => { const s = window.__emberisle.getState().state; return s.current === "p0" && s.phase === "main" && s.turn > turn; }, game.turn);
      pair.page.send(JSON.stringify({ type: "error", message: "Slow down." }));
      await until(page, "the other refusal", () => window.__emberisle.getState().error === "Slow down.");
      await closed(page, "last turn's goods stay away");
      await openSheet(page);
      assert.equal(await goods(page), EMPTY, "the next sheet starts empty");
    }],
    ["reached the host, answer lost", "EEEE", async (page) => {
      await pick(page);
      net.hold("down");
      await ask(page);
      await wait("the offer at the host", () => net.reached.length);
      await page.waitForTimeout(200);
      await drop(page);
      await back(page);
      await mine(page);
      await closed(page, "the table already has the offer");
      assert.deepEqual(net.reached, ["tradeAsk"], "the host is asked once");
    }],
    ["reached the host, taken while away", "FFFF", async (page) => {
      const p1 = await other("FFFF", "p1");
      await pick(page);
      net.hold("down");
      await ask(page);
      await p1.answer(true);
      await wait("the deal", () => !p1.seat.offer);
      await drop(page);
      await back(page);
      await until(page, "the deal", () => window.__emberisle.getState().state.players[0].resources.ore === 1);
      await closed(page, "the deal is done");
      await openSheet(page);
      assert.equal(await goods(page), EMPTY, "the next sheet starts empty");
    }],
    ["another refusal while the offer is on its way", "MMMM", async (page) => {
      await pick(page);
      net.hold("up");
      await ask(page);
      [...net.socks][0].page.send(JSON.stringify({ type: "error", message: "Slow down.", request: "need" }));
      await until(page, "the refusal", () => window.__emberisle.getState().error === "Slow down.");
      await closed(page, "a refused need is not this offer's answer");
      net.release("up");
      await mine(page);
      await closed(page, "the offer is out");
    }],
    ["accepted, declined and withdrawn", "GGGG", async (page) => {
      const p1 = await other("GGGG", "p1"), p2 = await other("GGGG", "p2");
      const over = () => until(page, "the end of the offer", () => !window.__emberisle.getState().offer);
      await pick(page, 1); await ask(page); await mine(page);
      await p1.answer(true); await over();
      await pick(page, 1); await ask(page); await mine(page);
      await p1.answer(false); await p2.answer(false); await over();
      await pick(page, 1); await ask(page); await mine(page);
      await page.getByTestId("trade-cancel").click(); await over();
      await openSheet(page);
      assert.equal(await goods(page), EMPTY, "the next sheet starts empty");
    }],
    ["a withdrawal that cannot be sent", "HHHH", async (page) => {
      await pick(page);
      await ask(page);
      await mine(page);
      await page.evaluate(() => (window.__closing = true));
      await says(page, "the withdrawal", () => page.getByTestId("trade-cancel").click());
      await page.evaluate(() => (window.__closing = false));
      await page.getByTestId("trade-cancel").click();
      await until(page, "the withdrawal", () => !window.__emberisle.getState().offer);
    }],
    ["an answer that cannot be sent", "KKKK", async (page) => {
      const p1 = await other("KKKK", "p1");
      p1.act({ type: "tradeAsk", give: { ore: 1 }, want: { timber: 1 } });
      const yes = page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true });
      await yes.waitFor();
      await page.evaluate(() => (window.__closing = true));
      await says(page, "the answer", () => yes.click());
      await page.evaluate(() => (window.__closing = false));
      await yes.click();
      await until(page, "the deal", () => window.__emberisle.getState().state.players[0].resources.ore === 1);
    }],
    ["refused in practice", null, async (page) => {
      await page.evaluate(() => window.__emberisle.getState().startAi());
      await page.waitForFunction(() => window.__emberisle.getState().state);
      await page.evaluate(() => {
        const api = window.__emberisle, s = api.getState(), me = s.localId;
        api.setState({ state: { ...s.state, phase: "main", rollOff: null, current: me, players: s.state.players.map((p) => (p.id === me ? { ...p, resources: { ...p.resources, timber: 3 } } : p)) } });
      });
      await pick(page);
      // The sheet offers only what the hand holds, so the refused offer goes in where the sheet hands it over.
      await page.evaluate(() => window.__emberisle.getState().askTable({ ore: 19 }, { timber: 1 }));
      assert.equal(await page.evaluate(() => window.__emberisle.getState().error), "You lack those goods.");
      await kept(page);
      await ask(page);
      await mine(page);
      await closed(page, "the offer is out");
    }],
  ];

  const failed = [];
  for (const [name, code, play] of cases) {
    if (process.env.TRADE_KEEP_ONLY && !name.includes(process.env.TRADE_KEEP_ONLY)) continue;
    Object.assign(net, { reached: [], stamp: null, state: null, down: false, held: { up: null, down: null } });
    try {
      await play(await open(code));
      console.log(`ok   ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`FAIL ${name}: ${e.message.replace(/\s+/g, " ").slice(0, 400)} ${JSON.stringify({ reached: net.reached })}`);
    }
    for (const context of browser.contexts()) await context.close();
  }
  assert.deepEqual(pageErrors, [], "no page errors");
  assert.deepEqual(failed, [], "every case passes");
  console.log("trade-keep-prove: PASS");
} finally {
  await browser?.close();
  await vite?.close();
  relay?.close();
  // The host may still be saving a room: let it exit before the exit handler removes its directory.
  if (host.exitCode === null) { host.kill(); await once(host, "exit"); }
}
process.exit(0);
