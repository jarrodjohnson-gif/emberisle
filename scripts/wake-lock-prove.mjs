// #3100: a seat in a running online game keeps the phone's screen on, and nothing else does. A real host and real pages, with
// a stand-in for navigator.wakeLock that counts requests and releases and, like a browser, drops the lock when the page hides.
// None at the title, in the waiting room, in practice, in pass and play or for a watcher. One when the online game starts,
// released at the win, on Leave table and when the seat is lost; a rematch takes a new one. Hidden and visible
// again: one new lock; hidden, the game ends, visible: none. A reload into a running game takes it, and a drop and reconnect
// keeps the one lock. Refused, missing, or answered late: no page error, no repeated asking and no lock left behind.
// Run with: node --import ./server/register.mjs scripts/wake-lock-prove.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { createGame } from "../src/lib/game/board.ts";

const port = Number(process.env.VITE_PORT || 18931);
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-wake-lock-"));
// The host keeps backups beside its rooms folder, so that is one level down and goes with the rest.
const rooms = path.join(dir, "rooms");
mkdirSync(rooms);

// Saved rooms, each one stronghold from Ember's win: ten points to win, nine on the island, and the goods in hand.
function room(code) {
  const g = createGame({ humans: ["Ember", "Tide", "Pine"].map((name) => ({ name })), bots: 0, seed: 559, wayfarerMode: "off" });
  Object.assign(g, { rollOff: null, log: [], victoryTarget: 10, phase: "main", current: "p0", turn: 9 });
  const far = [];
  for (const v of g.vertices) if (far.length < 6 && !far.some((f) => f.hexes.some((h) => v.hexes.includes(h)))) far.push(v);
  assert.ok(far.length >= 5, `only ${far.length} spots apart`);
  far.slice(0, 5).forEach((v, i) => { v.building = { playerId: "p0", kind: i < 4 ? "stronghold" : "outpost" }; });
  for (const kind of Object.keys(g.players[0].resources)) g.players[0].resources[kind] = 3;
  g.players[1].kind = g.players[2].kind = "bot";
  const seats = g.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `fixture-${p.id}`, ...(i ? { bot: true } : {}) }));
  writeFileSync(path.join(rooms, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game: g, seats, shape: 2, savedAt: Date.now(), victoryTarget: 10, wayfarerMode: "off" }));
  return far[4].id;
}
const WIN = { WAKE: room("WAKE"), LATE: room("LATE"), GONE: room("GONE") };

let host, hostPort, stderr = "", browser;
async function startHost() {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, RESULTS_DIR: path.join(dir, "results"), PROFILES_DIR: path.join(dir, "profiles"), GRACE_MS: "600000", HOLD_MS: "600000", TURN_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  host.stderr.on("data", (d) => (stderr += d));
  hostPort = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
    host.on("exit", (c) => reject(Error(`host ${c}: ${stderr}`)));
  });
}

// The stand-in. `kind`: "grant", "refuse", "late" (answered by __wake.answer()) or "missing" (no wakeLock at all).
const standIn = (kind) => {
  const wake = (window.__wake = { requests: 0, releases: 0, held: new Set(), most: 0, waiting: [] });
  let hidden = false;
  Object.defineProperty(document, "hidden", { get: () => hidden });
  Object.defineProperty(document, "visibilityState", { get: () => (hidden ? "hidden" : "visible") });
  wake.show = (visible) => {
    hidden = !visible;
    if (hidden) for (const l of [...wake.held]) l.drop();
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  };
  const grant = () => {
    const l = { released: false, type: "screen", drop: () => { l.released = true; wake.held.delete(l); }, release: async () => { if (!l.released) wake.releases++; l.drop(); } };
    wake.held.add(l);
    wake.most = Math.max(wake.most, wake.held.size);
    return l;
  };
  const refusal = () => new DOMException("not now", "NotAllowedError");
  wake.answer = (yes) => wake.waiting.shift()(yes);
  const request = () => {
    wake.requests++;
    if (kind === "refuse" || hidden) return Promise.reject(refusal());
    if (kind === "late") return new Promise((resolve, reject) => wake.waiting.push((yes) => (yes ? resolve(grant()) : reject(refusal()))));
    return Promise.resolve(grant());
  };
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: kind === "missing" ? undefined : { request } });
  // Every socket the page opens, so a check can cut the connection. After __seatGone a rejoin asks with a secret no seat has.
  const Native = window.WebSocket;
  window.__sockets = [];
  window.WebSocket = new Proxy(Native, { construct: (T, args) => { 
    const s = new T(...args);
    const send = s.send.bind(s);
    s.send = (d) => send(window.__seatGone ? d.replace(/"secret":"[^"]+"/, '"secret":"nobody"') : d);
    window.__sockets.push(s);
    return s;
  } });
};

const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
const errors = [];
const url = (query = "") => `http://127.0.0.1:${port}/?host=${encodeURIComponent(`ws://127.0.0.1:${hostPort}`)}${query}`;

async function open({ kind = "grant", seat, query } = {}) {
  const context = await browser.newContext({ viewport: { width: 440, height: 956 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  await context.addInitScript(standIn, kind);
  await context.addInitScript((code) => {
    localStorage.setItem("emberisle-first-game-coach", '"done"');
    if (!code || localStorage.getItem("seated")) return;
    localStorage.setItem("seated", "1");
    localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: "fixture-p0" }));
    localStorage.setItem("emberisle-seat-live", code);
  }, seat);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${kind} ${seat ?? ""}: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${kind} ${seat ?? ""}: ${m.text()}`));
  await page.goto(url(query));
  await page.waitForFunction(() => window.__emberisle);
  return page;
}
const playing = (page) => page.waitForFunction(() => { const s = window.__emberisle?.getState(); return s?.screen === "play" && s.state && s.state.phase !== "over"; });
const wake = (page) => page.evaluate(async () => {
  // Two turns of the task queue, so an answered request or release has run its course.
  for (let i = 0; i < 2; i++) await new Promise((r) => setTimeout(r, 0));
  const { requests, releases, held, most } = window.__wake;
  return { requests, releases, held: held.size, most };
});
async function is(page, want, what) {
  const got = await wake(page);
  for (const [k, v] of Object.entries(want)) assert.equal(got[k], v, `${what}: ${k} ${got[k]}, want ${v} (${JSON.stringify(got)})`);
  assert.ok(got.most <= 1, `${what}: ${got.most} locks at once`);
  console.log(`ok   ${what}: ${got.requests} asked, ${got.releases} released, ${got.held} held`);
}
const show = (page, visible) => page.evaluate((v) => window.__wake.show(v), visible);
const button = (page, name) => page.getByRole("button", { name, exact: true });
const win = async (page, code) => {
  await page.evaluate((vertexId) => window.__emberisle.getState().dispatch({ type: "buildStronghold", vertexId }), WIN[code]);
  await page.waitForFunction(() => window.__emberisle.getState().state?.phase === "over");
};

try {
  await startHost();
  await vite.listen();
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  // Practice, and pass and play.
  for (const name of ["Play with bots", "Pass and play"]) {
    const page = await open();
    await is(page, { requests: 0 }, "title");
    await button(page, name).click();
    await playing(page);
    await show(page, false);
    await show(page, true);
    await is(page, { requests: 0 }, name);
    await page.context().close();
  }

  // The waiting room, the start, a watcher, and Leave table.
  {
    const page = await open();
    await button(page, "Host a table").click();
    const code = (await page.getByTestId("table-code").textContent()).trim();
    for (let i = 0; i < 2; i++) {
      await page.getByTestId("add-bot").first().click();
      await page.waitForFunction((n) => window.__emberisle.getState().seats.length === n, i + 2);
    }
    await button(page, "Ready").click();
    await show(page, false);
    await show(page, true);
    await is(page, { requests: 0 }, "waiting room");
    await button(page, "Start").click();
    await playing(page);
    await is(page, { requests: 1, releases: 0, held: 1 }, "the online game starts");

    const watcher = await open({ query: `&watch=${code}` });
    await button(watcher, "Watch").click();
    await playing(watcher);
    await show(watcher, false);
    await show(watcher, true);
    await is(watcher, { requests: 0 }, "a watcher");
    await watcher.context().close();

    await button(page, "Table menu").click();
    await button(page, "Leave table").click();
    await page.getByTestId("leave-confirm").getByRole("button", { name: /^Leave/ }).click();
    await page.waitForFunction(() => window.__emberisle.getState().screen === "title");
    await show(page, false);
    await show(page, true);
    await is(page, { requests: 1, releases: 1, held: 0 }, "Leave table, then the title");
    await page.context().close();
  }

  // A reload into a running game, a page switch, a drop, the win, a rematch, and a lost seat.
  {
    const page = await open({ seat: "WAKE" });
    await playing(page);
    await is(page, { requests: 1, held: 1 }, "a page opened on a running game");
    await page.reload();
    await playing(page);
    await is(page, { requests: 1, held: 1 }, "a reload into a running game");
    await show(page, false);
    await is(page, { requests: 1, held: 0 }, "hidden");
    await show(page, true);
    await is(page, { requests: 2, held: 1 }, "visible again");

    const synced = await page.evaluate(() => {
      const s = window.__emberisle.getState();
      window.__sockets.at(-1).close();
      return s.synced;
    });
    await page.waitForFunction(() => /^Reconnecting/.test(window.__emberisle.getState().error ?? ""));
    await is(page, { requests: 2, releases: 0, held: 1 }, "the connection drops");
    await page.waitForFunction((n) => window.__emberisle.getState().synced > n, synced);
    await is(page, { requests: 2, releases: 0, held: 1 }, "reconnected");

    await win(page, "WAKE");
    await is(page, { requests: 2, releases: 1, held: 0 }, "the win");
    await page.getByTestId("win-again").click();
    await playing(page);
    await is(page, { requests: 3, releases: 1, held: 1 }, "a rematch");

    // The connection drops again, and this time the host no longer has the seat.
    await page.evaluate(() => { window.__seatGone = true; window.__sockets.at(-1).close(); });
    await page.waitForFunction(() => window.__emberisle.getState().screen === "title");
    assert.equal(await page.evaluate(() => window.__emberisle.getState().error), "Lost the table");
    await is(page, { requests: 3, releases: 2, held: 0 }, "the seat is lost");
    await page.context().close();
  }

  // Refused, missing and answered late, on the other saved games. LATE ends last, while the page is hidden.
  {
    const refused = await open({ kind: "refuse", seat: "LATE" });
    await playing(refused);
    // More store updates must not ask again; a return to the page asks once more.
    await refused.evaluate(() => { for (let i = 0; i < 5; i++) window.__emberisle.setState({ unread: i }); });
    await is(refused, { requests: 1, held: 0 }, "refused, and not asked again");
    await show(refused, false);
    await show(refused, true);
    await is(refused, { requests: 2, held: 0 }, "refused, asked once more on return");
    await refused.context().close();

    const missing = await open({ kind: "missing", seat: "LATE" });
    await playing(missing);
    await show(missing, false);
    await show(missing, true);
    assert.equal(await missing.evaluate(() => navigator.wakeLock), undefined);
    await is(missing, { requests: 0, held: 0 }, "no wake lock in the browser");
    await missing.context().close();

    const late = await open({ kind: "late", seat: "LATE" });
    await playing(late);
    // The page is hidden and shown while the first request is still out, and that one is then refused.
    await show(late, false);
    await show(late, true);
    await is(late, { requests: 1, held: 0 }, "one request out at a time");
    await late.evaluate(() => window.__wake.answer(false));
    await is(late, { requests: 2, held: 0 }, "refused after a page switch, asked again");
    await late.evaluate(() => window.__wake.answer(true));
    await is(late, { requests: 2, held: 1 }, "answered late, still playing");
    await late.context().close();

    const gone = await open({ kind: "late", seat: "GONE" });
    await playing(gone);
    await is(gone, { requests: 1, held: 0 }, "a request is out");
    await gone.evaluate(() => window.__emberisle.getState().goTitle());
    await gone.evaluate(() => window.__wake.answer(true));
    await is(gone, { requests: 1, releases: 1, held: 0 }, "answered after leaving, let go at once");
    await gone.context().close();

    const page = await open({ seat: "LATE" });
    await playing(page);
    await show(page, false);
    await win(page, "LATE");
    await show(page, true);
    await is(page, { requests: 1, held: 0 }, "the game ended while hidden");
    await page.context().close();
  }

  assert.deepEqual(errors, [], "page errors");
  console.log("wake-lock-prove: all passed");
} catch (e) {
  console.error(e, errors, stderr);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await vite.close();
  // The host may still be saving a room, so its folder goes only once it has exited.
  if (host && host.exitCode === null) {
    const exited = once(host, "exit");
    host.kill();
    await exited;
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
