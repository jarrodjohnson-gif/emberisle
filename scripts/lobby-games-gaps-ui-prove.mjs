// #3309: rules in LobbyTicTacToe.tsx and OpenTables.tsx that no other proof noticed when broken. The tic-tac-toe panel is
// given its seats and games through the store, and the open-table list talks to a stand-in host inside the page, so each
// state is exact and no second player is needed. The browser's clock drives the list's polling and redial waits.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { pauseHealthClock } from "./health-clock.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";

const ok = (what) => console.log(`ok ${what}`);
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-gaps-ui-"));
let host;
let vite;
let browser;
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    assert.ok(Date.now() < end, `waited for ${what}`);
    await sleep(20);
  }
}

const problems = [];
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => problems.push(String(e)));
  return page;
}

// The tic-tac-toe tile and board.
async function ticTacToe(url) {
  const page = await newPage();
  await page.goto(url);
  await page.waitForFunction(() => !!window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().hostTable());
  await page.getByRole("tab", { name: "Play games" }).click();
  const tile = page.getByTestId("ttt-tile");
  const board = page.getByTestId("ttt");
  await tile.waitFor();
  const me = await page.evaluate(() => {
    const s = window.__emberisle.getState();
    window.sent = [];
    window.__emberisle.setState({ net: { ...s.net, ttt: (type, fields) => window.sent.push([type, fields]) } });
    return s.seats[0];
  });
  const mine = { ...me, color: "#c0392b" };
  const tide = { ...me, id: "s1", name: "Tide", color: "#2471a3" };
  const bot = { ...me, id: "s2", name: "Bot", bot: true };
  const away = { ...me, id: "s3", name: "Moss", away: true };
  const set = (state) => page.evaluate((s) => window.__emberisle.setState(s), state);
  const sent = () => page.evaluate(() => window.sent.splice(0));
  const line = () => tile.locator("span > span").textContent();
  const button = (name) => tile.getByRole("button", { name, exact: true });
  const picks = tile.locator(".lx-pick button");
  const game = (over = {}) => ({ id: "g1", x: me.id, o: "s1", board: ".........", status: "playing", turn: me.id, winner: null, line: null, ...over });
  const show = (over) => set({ ttt: { type: "ttt", game: game(over) } });
  const gone = (reason, by) => set({ ttt: { type: "ttt", game: null, id: "g1", reason, by } });

  await set({ seats: [mine, bot, away], ttt: null });
  await until(async () => (await line()) === "Needs a table-mate", "nobody to invite");
  assert.equal(await button("Play").isDisabled(), true, "Play is off with nobody to invite");
  ok("with only a bot and an away seat the tile needs a table-mate and Play is off");

  await set({ seats: [mine, tide, bot, away] });
  await until(async () => (await line()) === "With a table-mate", "a table-mate");
  await button("Play").click();
  assert.deepEqual(await picks.allTextContents(), ["Tide"], "only the people who are here");
  await button("Cancel").click();
  assert.equal(await picks.count(), 0, "Cancel closes the picker");
  await button("Play").click();
  await picks.first().click();
  assert.deepEqual(await sent(), [["tttInvite", { to: "s1" }]]);
  assert.equal(await picks.count(), 0, "choosing a name closes the picker");
  ok("the picker lists table-mates who are here, closes on Cancel and on a choice, and invites the one chosen");

  await button("Play").click();
  await set({ seats: [mine] });
  await set({ seats: [mine, tide] });
  await until(async () => (await line()) === "With a table-mate", "no picker after the last table-mate left");
  assert.equal(await picks.count(), 0);
  await button("Play").click();
  await show({ status: "invited", turn: null });
  await gone("closed", me.id);
  await until(async () => (await line()) === "With a table-mate", "my own close leaves no note");
  assert.equal(await picks.count(), 0);
  ok("the picker does not come back after a table-mate returns or a game ends, and my own close leaves no note");

  for (const [reason, text] of [["declined", "Tide said no."], ["closed", "Tide closed the game."], ["left", "Tide left."]]) {
    await gone(reason, "s1");
    await until(async () => (await line()) === text, text);
  }
  await gone("start", null);
  await until(async () => (await line()) === "With a table-mate", "a table start leaves no note");
  await gone("left", "s9");
  await until(async () => (await line()) === "Your table-mate left.", "a seat that is gone");
  ok("notes: said no, closed, left, nothing at the start, and \"Your table-mate\" for a seat that is gone");

  await show({ status: "invited", turn: null });
  await until(async () => (await line()) === "Waiting for Tide…", "waiting");
  await button("Cancel").click();
  assert.deepEqual(await sent(), [["tttClose", { id: "g1" }]]);
  await gone("closed", me.id);
  const theirs = { status: "invited", turn: null, x: "s1", o: me.id };
  await show(theirs);
  await until(async () => (await line()) === "Tide wants to play", "invited");
  await button("No").click();
  assert.deepEqual(await sent(), [["tttAnswer", { id: "g1", yes: false }]]);
  await button("Play").click();
  assert.deepEqual(await sent(), [["tttAnswer", { id: "g1", yes: true }]]);
  assert.equal(await board.count(), 0, "no board before the game starts");
  await show({ ...theirs, status: "playing", turn: "s1" });
  await board.waitFor();
  assert.equal(await page.getByTestId("ttt-turn").textContent(), "Tide's turn");
  assert.match(await board.locator(".lx-who").textContent(), /You O.*Tide X/);
  ok("Cancel, No and Play send what they say, and the invited seat's board opens with the game, as O");

  await gone("closed", "s1");
  await board.waitFor({ state: "detached" });
  await page.getByRole("heading", { name: "While you wait" }).waitFor();
  await show({ status: "invited", turn: null });
  await show();
  await board.waitFor();
  assert.match(await board.locator(".lx-who").textContent(), /You X.*Tide O/);
  await board.getByRole("button", { name: "Hide", exact: true }).click();
  await board.waitFor({ state: "detached" });
  await show({ board: "x........", turn: "s1" });
  await until(async () => (await line()) === "You and Tide", "a move leaves a hidden board hidden");
  assert.equal(await board.count(), 0);
  await button("Open").click();
  await board.waitFor();
  ok("the inviter's board opens when the invite is taken, and after Hide only Open brings it back");

  const cells = board.locator(".lx-grid button");
  const disabled = () => cells.evaluateAll((els) => els.map((el) => el.disabled));
  await show({ board: "xo......." });
  await until(async () => (await cells.nth(1).textContent()) === "O", "the board");
  assert.deepEqual(await disabled(), [true, true, false, false, false, false, false, false, false], "taken squares are off");
  assert.deepEqual(await cells.evaluateAll((els) => els.slice(0, 3).map((el) => el.getAttribute("aria-label"))), ["Square 1, X", "Square 2, O", "Square 3"]);
  assert.deepEqual(await cells.evaluateAll((els) => els.slice(0, 2).map((el) => getComputedStyle(el).color)), ["rgb(192, 57, 43)", "rgb(36, 113, 163)"], "each mark in its seat's colour");
  assert.equal(await board.getByRole("button", { name: "Play again" }).count(), 0, "no Play again during play");
  await cells.nth(5).click();
  assert.deepEqual(await sent(), [["tttMove", { id: "g1", cell: 5 }]]);
  await show({ board: "x........", turn: "s1" });
  await until(async () => (await disabled()).every(Boolean), "every square off on the other turn");
  ok("squares: taken ones and the other turn are off, each is read out with its mark and drawn in its colour, a tap sends that square");

  await show({ board: "xxxoo....", status: "won", turn: null, winner: me.id, line: [0, 1, 2] });
  await until(async () => (await page.getByTestId("ttt-turn").textContent()) === "You won", "a win");
  assert.deepEqual(await disabled(), Array(9).fill(true), "no square is live after the game");
  assert.deepEqual(await cells.evaluateAll((els) => els.flatMap((el, i) => (el.classList.contains("lx-win") ? [i] : []))), [0, 1, 2]);
  await board.getByRole("button", { name: "Play again" }).click();
  assert.deepEqual(await sent(), [["tttAgain", { id: "g1" }]]);
  await show({ status: "won", turn: null, winner: "s1" });
  await until(async () => (await page.getByTestId("ttt-turn").textContent()) === "Tide won", "their win");
  await show({ status: "draw", turn: null });
  await until(async () => (await page.getByTestId("ttt-turn").textContent()) === "Draw", "a draw");
  await board.getByRole("button", { name: "Quit game" }).click();
  assert.deepEqual(await sent(), [["tttClose", { id: "g1" }]]);
  ok("a win marks its line and names the winner, a draw says Draw, and Play again and Quit game send");

  await set({ spectator: true });
  await board.waitFor({ state: "detached" });
  assert.equal(await tile.count(), 0, "a watcher gets no tile");
  ok("a watcher gets neither the tile nor the board");
  await page.context().close();
}

const TABLES = [
  { code: "AAAA", name: "Ash's table", seated: 2, total: 4, status: "lobby" },
  { code: "BBBB", name: "Bo's table", seated: 4, total: 4, status: "lobby" },
  { code: "CCCC", name: "Cy's table", seated: 3, total: 4, status: "playing" },
  { code: "DDDD", name: "Di's table", seated: 4, total: 6, status: "over" },
];

// A stand-in host inside the page. `up: false` drops every new connection, as a host that is down does.
async function standIn(page, pattern) {
  const fake = { up: true, tables: TABLES, dials: 0, lists: 0, frames: [], sockets: [] };
  await page.routeWebSocket(pattern, (ws) => {
    fake.dials++;
    if (!fake.up) return void ws.close();
    fake.sockets.push(ws);
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      fake.frames.push(msg);
      if (msg.type !== "list") return;
      fake.lists++;
      ws.send(JSON.stringify({ type: "openTables", tables: fake.tables }));
    });
  });
  fake.drop = async () => {
    fake.up = false;
    for (const ws of fake.sockets.splice(0)) await ws.close();
  };
  return fake;
}

async function openTables(base) {
  const page = await newPage();
  const fake = await standIn(page, /stand-in/);
  await page.clock.install();
  await page.goto(`${base}?host=ws://stand-in.test`);
  const entries = page.getByTestId("open-table-entry");
  const list = page.getByTestId("open-tables");
  await list.waitFor();
  assert.deepEqual((await entries.allInnerTexts()).map((t) => t.split("\n").filter(Boolean)), [
    ["Ash's table", "2/4 seated", "Join"],
    ["Bo's table", "4/4 full", "Full"],
    ["Cy's table", "3/4 · in game", "Watch"],
    ["Di's table", "4/6 · game over", "Watch"],
  ]);
  assert.equal(await page.getByTestId("open-table-join").count(), 1, "only the table with room offers Join");
  assert.equal(await page.getByTestId("open-table-watch").count(), 2);
  ok("each row: seats, its state, and Join, Full or Watch");

  // Join and Watch each open a connection of their own and say which table.
  for (const [name, watch] of [["Join Ash's table", false], ["Watch Cy's table", true]]) {
    const fresh = await newPage();
    const theirs = await standIn(fresh, /stand-in/);
    await fresh.goto(`${base}?host=ws://stand-in.test`);
    await fresh.getByRole("button", { name, exact: true }).click();
    const code = watch ? "CCCC" : "AAAA";
    await until(() => theirs.frames.some((m) => m.code === code), `${name} to reach the host`);
    assert.equal(theirs.frames.find((m) => m.code === code).watch === true, watch, `${name}: watching ${watch}`);
    await fresh.context().close();
  }
  ok("Join takes a seat and Watch only watches, each at the table named on the button");

  const toggle = page.getByTestId("open-mode-toggle");
  const look = () => toggle.evaluate((el) => [el.getAttribute("aria-pressed"), el.title, el.querySelector("svg").classList.contains("lucide-g") ? "globe" : "lock"]);
  assert.deepEqual(await look(), ["false", "Code needed", "lock"]);
  await toggle.click();
  assert.deepEqual(await look(), ["true", "Anyone can join", "globe"]);
  await toggle.click();
  assert.deepEqual(await look(), ["false", "Code needed", "lock"]);
  ok("the toggle turns on and off, with its hint and picture");

  // From here the clock moves only when told to. Sockets are real, so each step is followed by a short real wait.
  await pauseHealthClock(page);
  await sleep(300);
  const step = async (ms) => {
    await page.clock.runFor(ms);
    await sleep(150);
  };
  await step(5000);
  let n = fake.lists;
  await step(4800);
  const early = fake.lists - n;
  await step(400);
  assert.ok(early <= 1 && fake.lists - n === 1, `one new ask in 5.2 s, got ${fake.lists - n}`);
  n = fake.lists;
  await step(10_000);
  assert.equal(fake.lists - n, 2, "and one every 5 s after that");
  ok("the list is asked for again every 5 s");

  // Moves the clock a little at a time until the next dial, and checks it came `wait` ms after the last one (or the drop).
  const redial = async (wait) => {
    const dials = fake.dials;
    let waited = 0;
    while (fake.dials === dials && waited < wait + 1000) {
      await page.clock.runFor(200);
      await sleep(50);
      waited += 200;
    }
    assert.ok(Math.abs(waited - wait) <= 400, `a redial after ${wait} ms, got ${waited}`);
  };
  await fake.drop();
  await list.waitFor({ state: "detached" });
  await sleep(150);
  for (const wait of [1000, 2000, 4000, 8000, 15000, 15000]) await redial(wait);
  ok("a lost host clears the list, and redials wait 1, 2, 4, 8, 15 and 15 s");

  fake.up = true;
  await step(15_300);
  await list.waitFor();
  await fake.drop();
  await list.waitFor({ state: "detached" });
  await sleep(150);
  await redial(1000);
  ok("once a list arrives, the next redial waits 1 s again");

  // The lost connection's poll is stopped: once back, the list is asked for as often as before, not twice as often.
  fake.up = true;
  await step(2300);
  await until(() => fake.sockets.length === 1, "a connection");
  n = fake.lists;
  await step(10_000);
  assert.equal(fake.lists - n, 2, "one poll, not one for each connection there has been");
  ok("after a reconnect there is one 5 s poll");
  await fake.drop();
  await list.waitFor({ state: "detached" });
  await sleep(150);

  fake.up = true;
  fake.tables = [];
  await step(2300);
  await until(() => fake.sockets.length === 1, "a connection");
  await step(5000);
  assert.equal(await list.count(), 0, "no heading over an empty list");
  ok("an empty list shows nothing");
  await page.context().close();
}

// Who looks for a list at all: a page the host served does, a static page does not.
async function served(base) {
  for (const marked of [false, true]) {
    const page = await newPage();
    const fake = await standIn(page, (u) => !u.search.includes("token="));
    if (marked) {
      await page.route(base, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replace("<head>", '<head><meta name="emberisle-host">') });
      });
    }
    await page.goto(base);
    await page.getByTestId("title-card").waitFor();
    if (marked) await page.getByTestId("open-tables").waitFor();
    else {
      await sleep(2000);
      assert.equal(fake.dials, 0, "a static page dials no host");
    }
    await page.context().close();
  }
  ok("a page the host served shows the list without ?host, and a static page dials nothing");
}

try {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: `${rooms}/results` },
  });
  const port = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  await Promise.all(["/src/lib/net/table.ts", "/src/components/game/online.ts", "/src/components/game/LobbyView.tsx", "/src/main.tsx"].map((f) => vite.environments.client.warmupRequest(f)));
  await vite.waitForRequestsIdle();
  const base = `http://127.0.0.1:${vite.httpServer.address().port}/`;
  browser = await chromium.launch({ paintBoard: false });
  await ticTacToe(`${base}?host=ws://127.0.0.1:${port}`);
  await openTables(base);
  await served(base);
  assert.deepEqual(problems, [], `browser errors:\n${problems.join("\n")}`);
  console.log("lobby-games-gaps-ui-prove: ok");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (vite) await vite.close().catch(() => {});
  host?.kill("SIGKILL");
}
