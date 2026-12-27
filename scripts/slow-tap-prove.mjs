// #3083: online, on a slow connection, a quick second tap must not be refused as an error.
// The real page plays through server/host.mjs behind a relay that adds 350 ms each way. The relay counts the moves it hands
// to the host, can hold them back, and can cut the connection. Every case plays its own saved table.
//   1. A double tap on Roll, End turn, a build, a discard, a wayfarer hex and a setup outpost reaches the host once, with no
//      error line and no error sound.
//   2. Another player's discard that lands first neither frees a second tap of yours nor loses your discard, and a push of
//      the same table does not free a second tap. On your own turn, too, the discard is taken (#3108).
//   3. While a move is on its way: a trade ask waits with its sheet open; a withdrawal waits; chat, stickers, needs and a
//      trade answer go out.
//   4. The wait ends: as the answering state lands, after a drop with the move unsent, after a drop with only its answer lost, after both kinds of refusal,
//      and after leaving for another table. The next tap plays.
// SLOW_TAP_ONLY=<text> runs the cases whose name holds it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import WebSocket, { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { legalRoads, stealTargets } from "../src/lib/game/rules.ts";
import { PROTO } from "../src/lib/net/proto.ts";
import { chromium } from "./proof-browser.mjs";

const DELAY = 350;
const GOODS = ["timber", "clay", "wool", "grain", "ore"];
const MOVES = new Set(["roll", "place", "buy", "play", "rob", "discard", "tradeBank", "pass", "tradeAsk", "tradeCancel"]);
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-slow-tap-"));

// A three-person table in `phase` with p0 to move and an outpost of p0's on a vertex with three paths.
function table(code, phase, change = () => {}) {
  const game = createGame({ humans: [{ name: "Ember" }, { name: "Joshua" }, { name: "Dune" }], bots: 0, seed: 14, wayfarerMode: "on" });
  Object.assign(game, { phase, rollOff: null, current: "p0", turn: 5, log: [] });
  for (const p of game.players) for (const r of GOODS) p.resources[r] = 0;
  if (phase !== "setupSettle") {
    const spot = game.vertices.find((v) => game.edges.filter((e) => e.va === v.id || e.vb === v.id).length === 3);
    spot.building = { playerId: "p0", kind: "outpost" };
  }
  change(game);
  const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}` }));
  writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now(), wayfarerMode: "on" }));
  return game;
}
const rich = (g) => { for (const r of GOODS) g.players[0].resources[r] = 4; };
// p1 rolled the seven, so p0 and p2 discard side by side.
const seven = (current) => (g) => {
  g.current = current;
  for (const i of [0, 2]) g.players[i].resources.grain = 8;
  g.discardNeeded = { p0: 4, p2: 4 };
};
table("RAAA", "roll");
table("PAAA", "main");
const buildGame = table("BAAA", "main", rich);
table("DAAA", "discard", seven("p1"));
const hexGame = table("WAAA", "robber");
table("SAAA", "setupSettle");
table("DBBB", "discard", seven("p1"));
table("PBBB", "main");
table("TAAA", "main", rich);
table("MAAA", "main", rich);
table("NAAA", "main");
table("CAAA", "main");
table("CBBB", "roll");
table("FAAA", "main");
table("FBBB", "discard", seven("p0"));
table("DCCC", "discard", seven("p0"));
table("HAAA", "main");
table("HBBB", "roll");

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

  // The slow connection. `sent` is every frame the page put on it, `reached` every move handed to the host, in order.
  // `up` or `down` held back keeps that direction's frames, in order, until `open()`. `late` makes the next move one from
  // the table before the one it was made on.
  const net = { sent: [], reached: [], held: { up: null, down: null }, late: false, socks: new Set() };
  net.hold = (way) => (net.held[way] = []);
  net.open = (way) => { const queue = net.held[way]; net.held[way] = null; queue?.forEach((go) => go()); };
  // Cut like a lost network: whatever is on its way, or held, is gone.
  net.cut = () => {
    for (const pair of net.socks) { pair.dead = true; pair.page.terminate(); pair.host.terminate(); }
    net.held = { up: null, down: null };
  };
  net.reset = () => { net.cut(); net.sent = []; net.reached = []; net.late = false; };
  relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  relay.on("connection", (page) => {
    const pair = { page, host: new WebSocket(`ws://127.0.0.1:${hostPort}`), dead: false };
    net.socks.add(pair);
    const ready = once(pair.host, "open").catch(() => {});
    const pass = (way, go) => setTimeout(async () => {
      await ready;
      const run = () => pair.dead || go();
      if (net.held[way]) net.held[way].push(run); else run();
    }, DELAY);
    page.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      net.sent.push(msg);
      if (net.late && MOVES.has(msg.type)) { net.late = false; msg.baseSeq -= 1; }
      pass("up", () => { if (MOVES.has(msg.type)) net.reached.push(msg.type); pair.host.send(JSON.stringify(msg)); });
    });
    pair.host.on("message", (raw) => pass("down", () => page.readyState === 1 && page.send(String(raw))));
    const end = () => { net.socks.delete(pair); pair.dead = true; page.close(); pair.host.close(); };
    page.on("close", end); pair.host.on("close", end);
    page.on("error", () => {}); pair.host.on("error", () => {});
  });

  const port = Number(process.env.VITE_PORT) || 18783;
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch();
  const pageErrors = [];

  async function seat(code) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.addInitScript((code) => {
      if (!sessionStorage.getItem("seated")) {
        sessionStorage.setItem("seated", "1");
        localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: `${code}-p0` }));
        localStorage.setItem("emberisle-seat-live", code);
        localStorage.setItem("emberisle-chat-open", "0");
      }
      // The error cue, as it is played (src/lib/sound.ts `ui_error`).
      window.__errorCues = 0;
      const start = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () { if (this.src.endsWith("/error_001.wav")) window.__errorCues++; return start.call(this); };
      // Nothing here looks at the island, so it is not painted.
      for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    }, code);
    await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${relay.address().port}`);
    await page.waitForFunction(() => window.__emberisle?.getState().state && window.__emberisle.getState().localId === "p0");
    // Sound starts with the page's first real tap, so one goes in the corner of the sea.
    await page.mouse.click(1, 1);
    // From here on, keep every refusal the store voices and every error line.
    await page.evaluate(() => {
      window.__refused = [];
      window.__emberisle.subscribe((s, was) => { if (s.errorSeq !== was.errorSeq || (s.error && s.error !== was.error && !/^Reconnecting/.test(s.error))) window.__refused.push(s.error); });
    });
    return page;
  }
  const until = async (page, what, fn, arg) => {
    try { await page.waitForFunction(fn, arg, { timeout: 15_000 }); } catch (cause) {
      const now = await page.evaluate(() => { const s = window.__emberisle.getState(); return { phase: s.state?.phase, current: s.state?.current, error: s.error, screen: s.screen, refused: window.__refused }; });
      throw Error(`${what} never came: ${JSON.stringify({ ...now, reached: net.reached })}`, { cause });
    }
  };
  const arrived = async (what, fn) => { for (const end = Date.now() + 10_000; !fn(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw Error(`${what} never came: ${JSON.stringify(net.reached)}`); };
  const phase = (page, p) => until(page, `phase ${p}`, (p) => window.__emberisle.getState().state?.phase === p, p);
  const current = (page, p) => until(page, `${p}'s turn`, (p) => window.__emberisle.getState().state?.current === p, p);
  const refused = (page) => page.evaluate(() => window.__refused);
  const cues = (page) => page.evaluate(() => window.__errorCues);
  const dispatch = (page, action) => page.evaluate((a) => window.__emberisle.getState().dispatch(a), action);
  const endTurn = (page) => page.getByRole("button", { name: "End turn", exact: true });
  // Long enough for a second move, and the host's answer to it, to cross both ways.
  const quiet = (page) => page.waitForTimeout(DELAY * 2 + 300);
  // Once only, and nothing said about it.
  const once1 = async (page, move) => {
    await quiet(page);
    assert.deepEqual({ reached: net.reached, refused: await refused(page), cues: await cues(page) }, { reached: [move], refused: [], cues: 0 }, "one move reaches the host and nothing is refused");
  };
  // Another player, straight to the host.
  const other = async (code, pid) => {
    const ws = new WebSocket(`ws://127.0.0.1:${hostPort}`);
    let stamp;
    const seen = new Promise((resolve) => ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.type === "state") { stamp = m.actionStamp; resolve(); } }));
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "hello", proto: PROTO, caps: [], code, secret: `${code}-${pid}` }));
    await seen;
    return { act: (msg) => ws.send(JSON.stringify({ ...msg, ...stamp, cid: `${pid}-${Math.random()}` })), close: () => ws.close() };
  };
  const pickFour = async (page) => { for (let i = 0; i < 4; i++) await page.getByTestId("discard-grain").click(); };
  const discard = (page) => page.getByRole("button", { name: "Discard 4", exact: true });
  const grain = (page) => page.evaluate(() => window.__emberisle.getState().state.players[0].resources.grain);

  const cases = [
    ["double tap: Roll", "RAAA", async (page) => {
      await page.getByRole("button", { name: "Roll", exact: true }).dblclick();
      await until(page, "the roll", () => window.__emberisle.getState().state.phase !== "roll");
      await once1(page, "roll");
    }],
    ["double tap: End turn", "PAAA", async (page) => {
      await endTurn(page).dblclick();
      await current(page, "p1");
      await once1(page, "pass");
    }],
    // The board is a canvas, so its taps go in where the board hands them over: pickEdge, pickHex, pickVertex.
    ["double tap: a build", "BAAA", async (page) => {
      const edge = legalRoads(buildGame, "p0", false)[0];
      await page.evaluate((edge) => { for (let i = 0; i < 2; i++) { const s = window.__emberisle.getState(); s.setBuildMode("path"); s.pickEdge(edge); } }, edge);
      await until(page, "the path", (edge) => window.__emberisle.getState().state.edges.find((e) => e.id === edge).path === "p0", edge);
      await once1(page, "place");
    }],
    ["double tap: a discard", "DAAA", async (page) => {
      await pickFour(page);
      await discard(page).dblclick();
      await until(page, "the discard", () => !window.__emberisle.getState().state.discardNeeded.p0);
      await once1(page, "discard");
      assert.equal(await grain(page), 4, "four goods are gone, not eight");
    }],
    ["double tap: a wayfarer hex", "WAAA", async (page) => {
      const hex = hexGame.hexes.find((h) => h.id !== hexGame.robberHex && stealTargets(hexGame, h.id, "p0").length === 0).id;
      await page.evaluate((hex) => { for (let i = 0; i < 2; i++) window.__emberisle.getState().pickHex(hex); }, hex);
      await phase(page, "main");
      await once1(page, "rob");
    }],
    ["double tap: a setup outpost", "SAAA", async (page) => {
      await page.evaluate(() => { const spot = window.__emberisle.getState().legal.outpost[0]; for (let i = 0; i < 2; i++) window.__emberisle.getState().pickVertex(spot); });
      await phase(page, "setupRoad");
      await once1(page, "place");
    }],
    ["another player's discard lands first", "DBBB", async (page) => {
      const p2 = await other("DBBB", "p2");
      await pickFour(page);
      net.hold("up");
      await discard(page).click();
      p2.act({ type: "discard", cards: { grain: 4 } });
      await until(page, "the other discard", () => !window.__emberisle.getState().state.discardNeeded.p2);
      await discard(page).click();
      await quiet(page);
      net.open("up");
      await until(page, "the discard", () => !window.__emberisle.getState().state.discardNeeded.p0);
      await once1(page, "discard");
      assert.equal(await grain(page), 4, "four goods are gone, not eight");
      p2.close();
    }],
    ["another player's discard lands first, on your turn", "DCCC", async (page) => {
      const p2 = await other("DCCC", "p2");
      await pickFour(page);
      net.hold("up");
      await discard(page).click();
      p2.act({ type: "discard", cards: { grain: 4 } });
      await until(page, "the other discard", () => !window.__emberisle.getState().state.discardNeeded.p2);
      net.open("up");
      await phase(page, "robber");
      await once1(page, "discard");
      assert.equal(await grain(page), 4, "four goods are gone, not eight");
      p2.close();
    }],
    // A player who sits back down makes the host send the same table again; that is not the answer to a move.
    ["the same table sent again first", "PBBB", async (page) => {
      net.hold("up");
      await endTurn(page).click();
      await page.evaluate(() => { const was = window.__emberisle.getState().state; window.__again = () => window.__emberisle.getState().state !== was; });
      const p2 = await other("PBBB", "p2");
      await until(page, "the table again", () => window.__again());
      await endTurn(page).click();
      net.open("up");
      await current(page, "p1");
      await once1(page, "pass");
      p2.close();
    }],
    ["what waits and what does not", "TAAA", async (page) => {
      const edge = legalRoads(buildGame, "p0", false)[0];
      net.hold("up");
      await dispatch(page, { type: "buildPath", edgeId: edge });
      const before = net.sent.length;
      const open = await page.evaluate(() => {
        const s = window.__emberisle.getState();
        s.setTradeOpen(true);
        s.askTable({ grain: 1 }, { ore: 1 });
        window.__emberisle.setState({ offer: { tradeId: "t0", from: "p0", fromName: "Ember", give: { grain: 1 }, want: { ore: 1 }, until: null } });
        s.cancelTrade();
        s.answerTrade(true);
        s.sendChat("hello");
        s.sendReact("wave");
        s.net.need(["ore"]);
        window.__emberisle.setState({ offer: null });
        return window.__emberisle.getState().tradeOpen;
      });
      await arrived("the frames that do not wait", () => net.sent.length >= before + 4);
      await quiet(page);
      assert.deepEqual(net.sent.slice(before).map((m) => m.type).filter((t) => t !== "healthPing"), ["tradeAnswer", "chat", "react", "need"], "an ask and a withdrawal wait; an answer, chat, a sticker and needs do not");
      assert.equal(open, true, "the sheet of a held ask stays open");
      // The invented offer's answer is refused, so only the ask that follows is read here.
      net.open("up");
      await until(page, "the path", (edge) => window.__emberisle.getState().state.edges.find((e) => e.id === edge).path === "p0", edge);
      await quiet(page);
      await page.evaluate(() => window.__emberisle.getState().askTable({ grain: 1 }, { ore: 1 }));
      await until(page, "the offer", () => window.__emberisle.getState().offer?.from === "p0");
      await page.evaluate(() => window.__emberisle.getState().cancelTrade());
      await until(page, "the withdrawal", () => !window.__emberisle.getState().offer);
      assert.deepEqual(net.reached, ["place", "tradeAsk", "tradeCancel"], "once the path is down, the ask and the withdrawal go");
    }],
    // A store subscriber hears the answering state while it is being applied; its move must not count as a second tap.
    ["a move made as the answer lands", "MAAA", async (page) => {
      await page.evaluate((edge) => {
        const stop = window.__emberisle.subscribe((s, was) => {
          if (s.state.seq === was.state.seq) return;
          stop();
          s.dispatch({ type: "endTurn" });
        });
        window.__emberisle.getState().dispatch({ type: "buildPath", edgeId: edge });
      }, legalRoads(buildGame, "p0", false)[0]);
      await current(page, "p1");
      assert.deepEqual({ reached: net.reached, refused: await refused(page) }, { reached: ["place", "pass"], refused: [] }, "both moves reach the host");
    }],
    ["dropped before the move arrived", "NAAA", async (page) => {
      net.hold("up");
      await endTurn(page).click();
      await arrived("End turn on the wire", () => net.sent.some((m) => m.type === "pass"));
      const back = await page.evaluate(() => window.__emberisle.getState().synced);
      net.cut();
      await until(page, "the rejoin", (n) => window.__emberisle.getState().synced > n, back);
      assert.deepEqual(net.reached, [], "the lost move is not replayed");
      await endTurn(page).click();
      await current(page, "p1");
      await once1(page, "pass");
    }],
    ["dropped before the answer arrived", "CBBB", async (page) => {
      net.hold("down");
      await page.getByRole("button", { name: "Roll", exact: true }).click();
      await arrived("the roll at the host", () => net.reached.length === 1);
      await quiet(page);
      net.cut();
      await until(page, "the roll", () => window.__emberisle.getState().state.phase !== "roll");
      assert.deepEqual(net.reached, ["roll"], "the roll is not replayed");
      if ((await page.evaluate(() => window.__emberisle.getState().state.phase)) === "robber") {
        await page.evaluate(() => { const s = window.__emberisle.getState(); s.pickHex(s.legal.wayfarer.find((h) => !s.legal.steal[h]?.length)); });
        await phase(page, "main");
      }
      await endTurn(page).click();
      await current(page, "p1");
      assert.deepEqual(await refused(page), [], "nothing is refused");
    }],
    ["refused by the rules", "FAAA", async (page) => {
      await dispatch(page, { type: "buyCard" });
      await until(page, "the refusal", () => window.__refused.length === 1);
      await until(page, "a real refusal's sound", () => window.__errorCues === 1);
      await endTurn(page).click();
      await current(page, "p1");
      assert.deepEqual(net.reached, ["buy", "pass"], "the next tap goes out at once");
    }],
    // The discard phase began with the table the page has, so a discard from the table before it is refused (server/host.mjs
    // freshAction).
    ["refused because the table changed", "FBBB", async (page) => {
      const p2 = await other("FBBB", "p2");
      await pickFour(page);
      net.late = true;
      net.hold("up");
      await discard(page).click();
      p2.act({ type: "discard", cards: { grain: 4 } });
      await until(page, "the other discard", () => !window.__emberisle.getState().state.discardNeeded.p2);
      net.open("up");
      await until(page, "the refusal", () => window.__refused.length === 1);
      await until(page, "the fresh table", () => window.__emberisle.getState().error === null);
      await discard(page).click();
      await phase(page, "robber");
      assert.deepEqual(net.reached, ["discard", "discard"], "the next tap goes out at once");
      assert.equal(await grain(page), 4, "four goods are gone, not eight");
      p2.close();
    }],
    ["left with a move on its way", "HAAA", async (page) => {
      net.hold("up");
      await endTurn(page).click();
      await page.evaluate(() => {
        window.__emberisle.getState().goTitle();
        localStorage.setItem("emberisle-seat", JSON.stringify({ code: "HBBB", secret: "HBBB-p0" }));
      });
      net.reset();
      await page.evaluate(() => window.__emberisle.getState().rejoinTable());
      await until(page, "the other table", () => window.__emberisle.getState().code === "HBBB" && window.__emberisle.getState().state?.phase === "roll");
      await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
      await until(page, "the roll", () => window.__emberisle.getState().state.phase !== "roll");
      await once1(page, "roll");
    }],
  ];

  const failed = [];
  for (const [name, code, play] of cases) {
    if (process.env.SLOW_TAP_ONLY && !name.includes(process.env.SLOW_TAP_ONLY)) continue;
    net.reset();
    const page = await seat(code);
    try {
      await play(page);
      console.log(`ok   ${name}`);
    } catch (e) {
      failed.push(name);
      console.log(`FAIL ${name}: ${e.message.split("\n")[0]} ${JSON.stringify({ reached: net.reached, refused: await refused(page).catch(() => null), cues: await cues(page).catch(() => null) })}`);
    }
    await page.context().close();
  }
  assert.deepEqual(pageErrors, [], "no page errors");
  assert.deepEqual(failed, [], "every case passes");
  console.log("slow-tap-prove: PASS");
} finally {
  await browser?.close();
  await vite?.close();
  relay?.close();
  // The host may still be saving a room: let it exit before the exit handler removes its directory.
  if (host.exitCode === null) { host.kill(); await once(host, "exit"); }
}
process.exit(0);
