// #3113: the game in WebKit, the engine of Safari and of every browser on an iPhone. Every other browser proof runs in
// Chromium. The built page, served by server/host.mjs as on game night, on Playwright's iPhone 17 Pro Max (440 px wide, touch):
// 1. A fresh visit: the loading screen fills, Start opens the title, Play with bots starts a practice game.
// 2. Practice: two outposts and two paths by tapping the board and Place, then three turns with Roll and End turn. Each piece has its
//    first-game tip in words, with Skip tips in reach, and sideways (step 4) the tip lies over no hex (#3342).
// 3. How to play, Costs, Game log, Sound, Build and Trade each open on the screen, and Close takes the tap.
// 4. The phone turns sideways and back, and the game carries on.
// 5. Online: one phone hosts, a second joins by its code, a bot takes the third seat. The two trade 1 for 1, a chat line
//    crosses, one phone loses its connection and comes back, and it closes the tab, opens a new one and comes back.
// 6. Pass and play: End turn puts "Pass to" the next seat over the tray (#3262). No hand shows until Show my hand is tapped,
//    upright, sideways and after a reload, and then it is the next seat's.
// After each step: no page error, console error or HTTP error (400 and up), nothing wider than the screen, and the controls the step
// uses are on the screen and take a tap. At each board step a screenshot must hold a painted board, not one flat colour.
// The dice and the bots are random, so a 7 (the discard and the wayfarer) is answered through the store when it comes.
// What this cannot show of a real iPhone: Safari's sound rules, the notch, the toolbars moving, low memory.
// Needs `npm run build` and `npx playwright install webkit`. Run: npm run webkit-prove
//   -- --engine chromium   the same steps in Chromium, to tell a WebKit fault from any other
//   -- --part practice     only steps 1 to 4; `--part online` is only step 5
//   -- --shots <folder>    also keeps a picture of each step; a failure always writes one to test-results/
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, devices, webkit } from "./proof-browser.mjs";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const ENGINE = arg("--engine") ?? "webkit";
assert.ok(["webkit", "chromium"].includes(ENGINE), `--engine ${ENGINE}: webkit or chromium`);
const PART = arg("--part");
assert.ok([null, "practice", "online"].includes(PART), `--part ${PART}: practice or online`);
const SHOTS = arg("--shots");
const { defaultBrowserType: _, ...PHONE } = devices["iPhone 17 Pro Max"];
const SIDEWAYS = devices["iPhone 17 Pro Max landscape"].viewport;
const STEP_MS = 30_000;
const TURNS = 3;
assert.ok(existsSync("dist/index.html"), "no dist/index.html: run npm run build first");

const T0 = Date.now();
const ok = (what) => console.log(`ok   ${what} +${((Date.now() - T0) / 1000).toFixed(1)}s`);
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-webkit-"));
// The bot at the table answers a trade after a minute, so the second phone always answers first.
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: `${rooms}/profiles`, RESULTS_DIR: `${rooms}/results`, TURN_MS: "600000", GRACE_MS: "600000", BOT_ANSWER_MS: "60000" },
  stdio: ["ignore", "pipe", "pipe"],
});
let hostLog = "";
host.stderr.on("data", (d) => (hostLog += d));
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

let browser;
const phones = [];
const errors = [];

async function phone(name, options = {}) {
  const p = { name, ctx: await browser.newContext({ ...PHONE, ...options }), page: null, offline: false };
  phones.push(p);
  await open(p);
  return p;
}
// A new tab in this phone's browser, on the game.
async function open(p) {
  const { name } = p;
  const page = (p.page = await p.ctx.newPage());
  page.setDefaultTimeout(STEP_MS);
  page.on("console", (m) => m.type() === "error" && !p.offline && errors.push(`${name}: console: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${name}: page error: ${e.stack ?? e}`));
  page.on("response", (r) => r.status() >= 400 && errors.push(`${name}: ${r.status()} ${r.url()}`));
  await page.goto(origin);
}

const until = (p, what, fn, a) =>
  p.page.waitForFunction(fn, a, { timeout: STEP_MS }).catch((cause) => {
    throw new Error(`${p.name}: ${what} never came`, { cause });
  });
const game = (p) =>
  p.page.evaluate(() => {
    const s = window.__emberisle.getState();
    const g = s.state;
    return { me: s.localId, phase: g.phase, seq: g.seq, turn: g.turn, mine: g.current === s.localId, owed: g.discardNeeded?.[s.localId] ?? 0, hand: { ...g.players.find((q) => q.id === s.localId).resources } };
  });
const moved = (p, seq) => until(p, `a game step after ${seq}`, (seq) => window.__emberisle.getState().state.seq > seq, seq);
const button = (p, name) => p.page.getByRole("button", { name, exact: true });

// The control is on the screen and a tap in its middle lands on it. Waits for a sheet's rise to end.
async function takesTap(p, what, loc) {
  await loc.waitFor();
  const read = () =>
    loc.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      const inside = r.width > 0 && r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
      return { ok: inside && !!hit && (el.contains(hit) || hit.contains(el)), box: [r.left, r.top, r.right, r.bottom].map(Math.round), hit: hit?.outerHTML.slice(0, 120) };
    });
  const end = Date.now() + 5000;
  let got = await read();
  while (!got.ok && Date.now() < end) {
    await p.page.waitForTimeout(100);
    got = await read();
  }
  assert.ok(got.ok, `${p.name}: ${what} is off the screen or covered: ${JSON.stringify(got)}`);
}
async function tap(p, name) {
  const b = typeof name === "string" ? button(p, name) : name;
  await takesTap(p, String(name), b);
  await b.tap();
}

let shots = 0;
async function clean(p, step) {
  const wide = await p.page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(wide[0] <= wide[1], `${p.name}, ${step}: the page is ${wide[0]} px wide on a ${wide[1]} px screen`);
  assert.deepEqual(errors, [], `${p.name}, ${step}: errors`);
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await p.page.screenshot({ path: path.join(SHOTS, `${String(++shots).padStart(2, "0")}-${step.replace(/\W+/g, "-")}.png`) });
  }
  ok(`${p.name}: ${step}`);
}

// How many colours a picture has (4 bits a channel) and the share of the commonest. Runs in the page, which can read a PNG.
const spread = async (png) => {
  const img = new Image();
  img.src = `data:image/png;base64,${png}`;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data;
  const seen = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  return { colours: seen.size, most: Math.max(...seen.values()) / (d.length / 4) };
};

// A picture of the board's part of the screen, read back in the page: a flat or empty canvas has a handful of colours.
async function painted(p, step) {
  await until(p, "a settled board", () => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  assert.equal(await p.page.getByTestId("canvas-fallback").count(), 0, `${p.name}, ${step}: the 3D board failed and its fallback shows`);
  const hole = await p.page.evaluate(() => {
    const i = window.__isle.insets();
    return { x: i.left, y: i.top, width: innerWidth - i.left - i.right, height: innerHeight - i.top - i.bottom };
  });
  // The first frames after a load or a turn of the phone can come late on a busy machine, so it looks again for 10 s.
  let got;
  for (const end = Date.now() + 10_000; ; await p.page.waitForTimeout(250)) {
    const png = (await p.page.screenshot({ clip: hole, scale: "css" })).toString("base64");
    got = await p.page.evaluate(spread, png);
    if ((got.colours >= 200 && got.most < 0.8) || Date.now() > end) break;
  }
  assert.ok(got.colours >= 200 && got.most < 0.8, `${p.name}, ${step}: the board is not painted: ${JSON.stringify(got)}`);
  await clean(p, `${step}, board painted (${got.colours} colours, ${Math.round(got.most * 100)}% the commonest)`);
}

// One setup piece by touch: tap the middlemost legal mark, then Place. A tap only marks the spot, so a missed one is repeated.
async function place(p) {
  const { seq, phase } = await game(p);
  for (let tries = 0; !(await p.page.getByTestId("place-chip").isVisible()); tries++) {
    assert.ok(tries < 5, `${p.name}, ${phase}: five taps on a legal mark brought up no Place`);
    await until(p, "a settled board", () => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
    const at = await p.page.evaluate(() => {
      const marks = window.__emberisle.getState().highlights();
      const isle = window.__isle;
      const i = isle.insets();
      const mid = { x: (i.left + innerWidth - i.right) / 2, y: (i.top + innerHeight - i.bottom) / 2 };
      const spots = [...marks.vertices, ...marks.edges].map((id) => isle.screenOf(id));
      return spots.sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0];
    });
    await p.page.touchscreen.tap(at.x, at.y);
    await p.page.getByTestId("place-chip").waitFor({ timeout: 3000 }).catch(() => {});
  }
  await tap(p, p.page.getByTestId("place-chip"));
  await moved(p, seq);
}

// Whatever a 7 asks of this phone, through the store.
const answerSeven = (p) =>
  p.page.evaluate(() => {
    const s = window.__emberisle.getState();
    const g = s.state;
    let left = g.discardNeeded?.[s.localId] ?? 0;
    if (g.phase === "discard" && left > 0) {
      const resources = {};
      for (const [r, n] of Object.entries(g.players.find((p) => p.id === s.localId).resources)) {
        const take = Math.min(left, n);
        if (take) resources[r] = take;
        left -= take;
      }
      return void s.dispatch({ type: "discard", resources });
    }
    if (g.phase !== "robber" || g.current !== s.localId) return;
    s.pickHex(s.highlights().hexes[0]);
    const steal = window.__emberisle.getState().pendingSteal;
    if (steal) s.dispatch({ type: steal.kind, hexId: steal.hexId, stealFrom: steal.targets[0] });
  });

// One thing the game waits on from this phone, or a wait for the others. Says what it did.
async function play(p) {
  const g = await game(p);
  if (g.owed || (g.mine && g.phase === "robber")) await answerSeven(p);
  else if (g.mine && /^setup/.test(g.phase)) await place(p);
  else if (g.mine && (g.phase === "roll" || g.phase === "rollOff")) await tap(p, "Roll");
  else return g;
  await moved(p, g.seq);
  return null;
}
const waiting = (p) =>
  until(p, "this phone's turn", () => {
    const s = window.__emberisle.getState();
    // A bot's offer waits for an answer: say no, as the No button does.
    if (s.offer && s.offer.from !== s.localId && !s.declined.includes(s.localId)) s.answerTrade(false);
    return s.state.phase !== "over" && (s.state.current === s.localId || (s.state.discardNeeded?.[s.localId] ?? 0) > 0);
  });
const toMain = async (p) => {
  for (;;) {
    await waiting(p);
    if ((await play(p))?.phase === "main") return;
  }
};

async function turnPhone(p, to, tag) {
  await p.page.setViewportSize(to);
  await until(p, "the turned board", (w) => innerWidth === w && document.querySelector("canvas")?.clientWidth === w, to.width);
  await takesTap(p, `End turn, ${tag}`, button(p, "End turn"));
  await takesTap(p, `Table menu, ${tag}`, button(p, "Table menu"));
  await painted(p, tag);
}

// The first-game tip in these words, inside the screen, over no hex when `clear`, and its Skip takes a tap (which it is not given).
async function tip(p, step, words, clear) {
  const card = p.page.getByTestId("first-game-coach").filter({ hasText: words });
  await card.waitFor();
  await takesTap(p, `Skip tips, ${step}`, card.getByRole("button", { name: "Skip tips" }));
  const over = await card.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return window.__isle.cueBoxes(window.__emberisle.getState().state.hexes.map((h) => h.id)).filter((b) => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top).length;
  });
  if (clear) assert.equal(over, 0, `${p.name}, ${step}: the tip lies over ${over} hexes`);
  ok(`${p.name}: ${step}, tip "${(await card.locator("p").innerText()).trim()}"`);
}

async function practice() {
  // 1 and 2. A practice game from a fresh visit. (Chromium's pages from proof-browser skip the loading screen.)
  const a = await phone("Solo", ENGINE === "webkit" ? { intro: true } : {});
  if (ENGINE === "webkit") await tap(a, "Start");
  await a.page.getByTestId("title-card").waitFor();
  await clean(a, "title");
  await tap(a, "Play with bots");
  await until(a, "a practice game", () => window.__emberisle.getState().state && window.__isle?.lastState);
  await painted(a, "practice game");
  let placed = 0;
  for (;;) {
    await waiting(a);
    const g = await game(a);
    if (g.phase === "roll") break;
    if (g.phase.startsWith("setup")) {
      // The opening's tips end with the second outpost, so its path has none.
      if (placed < 3) await tip(a, `piece ${placed + 1}`, g.phase === "setupRoad" ? "Place a path from your outpost. Drag the island to turn it." : placed ? "Place your second outpost." : "Place an outpost. Hexes with a 6 or an 8 pay most often.");
      placed++;
    }
    await play(a);
  }
  assert.equal(placed, 4, "two outposts and two paths");
  await clean(a, "setup by touch");
  for (let turn = 1; turn <= TURNS; turn++) {
    await toMain(a);
    await clean(a, `turn ${turn} rolled`);
    if (turn === TURNS) break;
    const { seq } = await game(a);
    await tap(a, "End turn");
    await moved(a, seq);
  }

  // 3. The sheets, on this phone's own turn, so Build and Trade are open to it.
  const menu = a.page.getByTestId("table-menu");
  const row = (name) => async () => {
    await tap(a, "Table menu");
    await tap(a, menu.getByRole("button", { name }));
  };
  for (const [name, open, sheet] of [
    ["How to play", row("How to play"), a.page.getByRole("dialog", { name: "How to play" })],
    ["Costs", row("Costs"), a.page.getByTestId("cost-card")],
    ["Game log", row("Game log"), a.page.getByTestId("game-log")],
    ["Sound", row(/^Sound/), a.page.getByRole("dialog", { name: "Sound", exact: true })],
    ["Build", () => tap(a, a.page.getByTestId("build-open")), a.page.getByTestId("build-list")],
    ["Trade", () => tap(a, "Trade"), a.page.getByTestId("trade-panel")],
  ]) {
    await open();
    await sheet.waitFor();
    const close = sheet.getByRole("button", { name: "Close", exact: true });
    await takesTap(a, `${name}: Close`, close);
    await clean(a, `${name} open`);
    await close.tap();
    await sheet.waitFor({ state: "detached" });
  }

  // 4. Sideways and back.
  await turnPhone(a, SIDEWAYS, "sideways");
  await tip(a, "sideways", "Tip ·", true);
  await turnPhone(a, PHONE.viewport, "upright again");
  const { seq } = await game(a);
  await tap(a, "End turn");
  await moved(a, seq);
  await clean(a, "the game carries on");
  await a.ctx.close();
}

async function online() {
  // 5. Two phones and a bot at one table.
  const h = await phone("Host");
  await tap(h, "Host a table");
  const table = (await h.page.getByTestId("table-code").textContent()).trim();
  const j = await phone("Guest");
  await j.page.getByRole("textbox", { name: "Join code" }).fill(table);
  await tap(j, j.page.getByRole("button", { name: /^Join/ }));
  await j.page.getByTestId("table-code").waitFor();
  await until(h, "the guest's seat", () => window.__emberisle.getState().seats.length === 2);
  await tap(h, h.page.getByTestId("add-bot").first());
  await until(h, "the bot's seat", () => window.__emberisle.getState().seats.length === 3);
  for (const p of [h, j]) await tap(p, "Ready");
  await clean(j, `joined table ${table}`);
  await tap(h, "Start");
  for (const p of [h, j]) {
    await until(p, "the table's game", () => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state && window.__isle?.lastState);
    await painted(p, "online game");
  }
  const both = async () => {
    const seqs = await Promise.all([h, j].map(async (p) => (await game(p)).seq));
    await Promise.all([h, j].map((p) => until(p, "the same game on both phones", (seq) => window.__emberisle.getState().state.seq >= seq, Math.max(...seqs))));
  };

  // Play until the phone whose turn it is holds a kind the other lacks room to refuse: any two different kinds will do.
  let asker, taker, give, want;
  for (let steps = 0; !asker; steps++) {
    assert.ok(steps < 200, "no two hands to trade in 200 steps");
    await both();
    let acted = false;
    for (const [p, o] of [[h, j], [j, h]]) {
      const g = await game(p);
      if (g.mine && g.phase === "main") {
        const theirs = (await game(o)).hand;
        give = Object.keys(g.hand).find((r) => g.hand[r] > 0 && Object.keys(theirs).some((w) => w !== r && theirs[w] > 0));
        want = give && Object.keys(theirs).find((w) => w !== give && theirs[w] > 0);
        if (want) [asker, taker] = [p, o];
        else {
          await tap(p, "End turn");
          await moved(p, g.seq);
        }
        acted = true;
        break;
      }
      if ((await play(p)) === null) {
        acted = true;
        break;
      }
    }
    if (acted) continue;
    await Promise.race([h, j].map((p) => waiting(p)));
  }
  const LABEL = { timber: "Wood", clay: "Brick", wool: "Sheep", grain: "Wheat", ore: "Stone" };
  const before = [await game(asker), await game(taker)];
  await tap(asker, "Trade");
  await tap(asker, `More ${LABEL[give]} to give`);
  await tap(asker, `More ${LABEL[want]} to want`);
  await tap(asker, "Ask the table");
  await tap(taker, "Yes");
  for (const p of [asker, taker]) await moved(p, before[0].seq);
  const after = [await game(asker), await game(taker)];
  assert.deepEqual(after[0].hand, { ...before[0].hand, [give]: before[0].hand[give] - 1, [want]: before[0].hand[want] + 1 }, "the asker's hand after the trade");
  assert.deepEqual(after[1].hand, { ...before[1].hand, [give]: before[1].hand[give] + 1, [want]: before[1].hand[want] - 1 }, "the other hand after the trade");
  await clean(asker, `traded 1 ${LABEL[give]} for 1 ${LABEL[want]}`);

  await tap(h, h.page.getByRole("button", { name: /^Open chat/ }));
  const line = h.page.getByTestId("chat-sheet").getByRole("textbox");
  await line.fill("Hello from Safari");
  await line.press("Enter");
  await until(j, "the chat line", () => JSON.stringify(window.__emberisle.getState().chat).includes("Hello from Safari"));
  await clean(h, "chat sent");
  await tap(h, "Close chat");

  // A lost connection, then a reload: the same seat both times.
  const seat = (await game(j)).me;
  j.offline = true;
  await j.ctx.setOffline(true);
  await j.page.evaluate(() => window.__emberisle.getState().net.drop());
  await until(j, "the notice of the drop", () => window.__emberisle.getState().error?.startsWith("Reconnecting"));
  await j.ctx.setOffline(false);
  const seated = (id) => {
    const s = window.__emberisle?.getState();
    return s?.screen === "play" && !s.error && s.state && s.localId === id;
  };
  await until(j, "its seat after the drop", seated, seat);
  j.offline = false;
  await clean(j, "back after a lost connection");
  // Not page.reload(): leaving a page while its chunks load makes WebKit reject them, and the game then reloads itself
  // (reloadOnStaleChunk in src/lib/lazy.ts), which sometimes cuts off the reload under test. Use a reload once that is fixed.
  await j.page.close();
  await open(j);
  await until(j, "its seat in a new tab", (id) => {
    const s = window.__emberisle?.getState();
    return s?.screen === "play" && !s.error && s.state && s.localId === id && window.__isle?.lastState;
  }, seat);
  await painted(j, "back in a new tab");
}

async function passing() {
  // 6. One phone, handed round. The opening places itself, the way a tap on a mark does; the turns are played by touch.
  const p = await phone("Passed round");
  await tap(p, "Pass and play");
  await until(p, "a pass and play game", () => window.__emberisle.getState().state && window.__isle?.lastState);
  await p.page.evaluate(() => {
    const now = () => window.__emberisle.getState();
    for (let n = 0; /^(rollOff|setup)/.test(now().state.phase); n++) {
      if (n > 200) throw new Error("the opening never ended");
      const { vertices, edges } = now().highlights();
      if (now().state.phase === "rollOff") now().dispatch({ type: "roll" });
      else if (vertices.length) now().pickVertex(vertices[0]);
      else now().pickEdge(edges[0]);
    }
  });
  const cover = p.page.getByTestId("pass-cover");
  const hand = p.page.getByTestId("hand-dock");
  const current = () => p.page.evaluate(() => window.__emberisle.getState().state.current);
  const covered = async (step) => {
    await takesTap(p, `Show my hand, ${step}`, button(p, "Show my hand"));
    const name = await p.page.evaluate(() => {
      const { players, current } = window.__emberisle.getState().state;
      return players.find((q) => q.id === current).name;
    });
    assert.ok((await cover.innerText()).startsWith(`Pass to ${name}`), `${p.name}, ${step}: the cover names ${name}`);
    assert.equal(await hand.filter({ visible: true }).count(), 0, `${p.name}, ${step}: no hand shows under the cover`);
    await clean(p, step);
  };
  const show = async () => {
    await p.page.waitForTimeout(500); // a second tap this close to the first does nothing, on purpose
    await tap(p, "Show my hand");
    await cover.waitFor({ state: "detached" });
    await hand.waitFor();
    assert.equal(await hand.getAttribute("data-seat"), await current(), `${p.name}: the hand is the next seat's`);
  };
  // One turn by touch. The hands are too small to owe a discard yet, so a 7 only moves the wayfarer.
  const turn = async () => {
    const { seq } = await game(p);
    await tap(p, "Roll");
    await moved(p, seq);
    await p.page.evaluate(() => {
      const s = window.__emberisle.getState();
      if (s.state.phase !== "robber") return;
      s.pickHex(s.highlights().hexes[0]);
      const steal = window.__emberisle.getState().pendingSteal;
      if (steal) s.chooseSteal(steal.targets[0]);
    });
    const from = await current();
    await tap(p, "End turn");
    await cover.waitFor();
    assert.notEqual(await current(), from, `${p.name}: the turn passed on`);
  };

  // The seat that places last also has the first turn, so the phone stays where it is.
  await hand.waitFor();
  assert.equal(await cover.count(), 0, `${p.name}: no cover for the seat that has the phone`);
  await turn();
  await covered("the next turn covered");
  await p.page.setViewportSize(SIDEWAYS);
  await until(p, "the turned board", (w) => innerWidth === w && document.querySelector("canvas")?.clientWidth === w, SIDEWAYS.width);
  await covered("covered sideways");
  await show();
  await clean(p, "the hand shown sideways");
  await p.page.setViewportSize(PHONE.viewport);
  await until(p, "the turned board", (w) => innerWidth === w && document.querySelector("canvas")?.clientWidth === w, PHONE.viewport.width);

  // The reload waits for the page's last chunks: online() says what WebKit does when it cuts one off.
  const before = await game(p);
  await p.page.waitForLoadState("networkidle");
  await p.page.reload();
  await until(p, "the same game after a reload", (seq) => {
    const s = window.__emberisle?.getState();
    return s?.screen === "play" && s.state?.seq === seq && window.__isle?.lastState;
  }, before.seq);
  await covered("covered after a reload");
  await show();
  await painted(p, "the hand shown after a reload");
  await turn();
  await clean(p, "the passed game carries on");
  await p.ctx.close();
}

let origin;
let code = 0;
try {
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the host did not start: ${hostLog}`)), 15_000);
    host.once("exit", (c) => reject(new Error(`the host exited ${c}: ${hostLog}`)));
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]), clearTimeout(timer));
    });
  });
  origin = `http://127.0.0.1:${port}/`;
  browser = await (ENGINE === "webkit" ? webkit.launch() : chromium.launch({ saved: true, cover: true }));
  console.log(`webkit-prove: ${browser.browserType().name()} ${browser.version()}, ${PHONE.viewport.width}x${PHONE.viewport.height} at ${PHONE.deviceScaleFactor}x`);
  assert.equal(browser.browserType().name(), ENGINE, "the engine under test");

  if (PART !== "online") await practice();
  if (PART !== "practice") await online();
  if (!PART) await passing();
  console.log(`webkit-prove: PASS in ${((Date.now() - T0) / 1000).toFixed(1)}s`);
} catch (e) {
  console.error("FAIL", e);
  if (errors.length) console.error(`page errors:\n${errors.join("\n")}`);
  mkdirSync("test-results", { recursive: true });
  for (const p of phones) {
    const file = `test-results/webkit-${p.name}.png`;
    if (!p.page.isClosed()) await p.page.screenshot({ path: file, timeout: 5000 }).then(() => console.error(`picture: ${file}`), () => {});
  }
  code = 1;
} finally {
  await browser?.close();
  // The host saves its tables as it stops: let it finish before the exit handler removes the folder.
  if (host.exitCode === null) {
    host.removeAllListeners("exit");
    host.kill();
    await Promise.race([once(host, "exit"), new Promise((r) => setTimeout(r, 5000))]);
  }
}
process.exit(code);
