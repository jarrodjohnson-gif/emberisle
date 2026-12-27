// #3329: the Trade sheet shows, in visible words, what one tap on the Bank button takes. With one brick in Give the offer sentence
// reads "Give 1 brick", and a tap at the bank takes 4.
// At each size, in a real practice game: the words name 4, 3 (any dock) and 2 (brick dock) brick for 1 wheat, and the tap takes
// exactly what they name; with too few brick no amount is promised and the button gives today's refusal; 8 brick for 2 wheat; a mixed Get.
// The words are whole, uncovered and on screen without scrolling, and nothing moves when they come. At 200% text the words keep
// their size but Close grows: they still stay clear of it, and all of Close still takes a tap.
// Pass and play has no offer sentence, so there the words also name a mixed Get. Zero page errors.
// SIZES=390x844,320x568 runs only those sizes (a debugging aid; CI runs them all).
// SHOTS=<folder> saves the sheet with 1 brick for 1 wheat at every size.
import assert from "node:assert/strict";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { RESOURCES, RESOURCE_LABEL } from "../src/lib/game/types.ts";

const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
const ALL_VIEWS = [
  { width: 390, height: 844, insets: NONE },
  { width: 320, height: 568, insets: NONE },
  { width: 440, height: 956, insets: NONE },
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 844, height: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  { width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  { width: 568, height: 320, insets: NONE },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 1280, height: 720, mouse: true },
];
const ONLY = process.env.SIZES?.split(",");
const VIEWS = ONLY ? ALL_VIEWS.filter((v) => ONLY.includes(`${v.width}x${v.height}`)) : ALL_VIEWS;

// A real game past setup. Every seat is human, so no bot moves while the sheet is open.
let base = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 11 });
for (let guard = 0; base.phase !== "roll"; guard++) {
  assert.ok(guard < 300, "real setup must reach the first roll");
  const result = applyAction(base, base.current, chooseBotAction(base, base.current));
  assert.equal(result.error, undefined, "setup bot action must be legal");
  base = result.state;
}
base.players.sort((a, b) => a.id.localeCompare(b.id));
Object.assign(base, { phase: "main", current: "p0", dice: [3, 4] });
for (const player of base.players) {
  player.kind = "human";
  player.resources = Object.fromEntries(RESOURCES.map((r) => [r, 0]));
}

// `dock`: null for the bank's 4:1, "any" for 3:1, "clay" for the 2:1 brick dock.
function table(brick, dock) {
  const game = structuredClone(base);
  for (const vertex of game.vertices) vertex.harbor = null;
  if (dock) game.vertices.find((v) => v.building?.playerId === "p0").harbor = dock;
  game.players[0].resources.clay = brick;
  for (const r of RESOURCES) game.bank[r] = 19 - (r === "clay" ? brick : 0);
  return game;
}

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const URL_ROOT = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const errors = [];
let browser;

const panelFor = (page) => page.getByTestId("trade-panel");
const bankFor = (page) => panelFor(page).locator(".trade-bank");

async function open(page, game, mode = "ai") {
  await page.evaluate(([state, mode]) => {
    window.__emberisle.setState({ state, mode, localId: "p0", tradeOpen: false, buildMode: "none", pendingPlace: null, offer: null, declined: [],
      tradeOutcome: null, error: null, announcement: null, toast: null, net: null });
  }, [game, mode]);
  await panelFor(page).waitFor({ state: "detached" });
  await page.evaluate(() => window.__emberisle.setState({ tradeOpen: true }));
  await panelFor(page).getByTestId("trade-give-clay").waitFor();
}

async function pick(page, side, bag) {
  for (const [r, n] of Object.entries(bag)) {
    const name = `More ${RESOURCE_LABEL[r]} to ${side}`;
    for (let i = 0; i < n; i++) await panelFor(page).getByRole("button", { name, exact: true }).click();
  }
}

// Every line a player can see that says "give N ... get N ...", other than the offer sentence: whole, on screen and uncovered, before any scroll.
const promises = (page) => page.evaluate(() => {
  const panel = document.querySelector('[data-testid="trade-panel"]');
  panel.querySelector(".trade-composer-scroll").scrollTop = 0;
  // A minus button is a 24 px circle in a 44 px tap area; only the circle can hide words.
  const drawn = document.createElement("style");
  drawn.textContent = ".trade-remove { pointer-events: none !important; } .trade-remove > span, .trade-bank-line { pointer-events: auto !important; }";
  document.head.append(drawn);
  const found = [];
  for (const el of panel.querySelectorAll("*")) {
    const text = el.textContent.trim();
    if (!/give \d+ .*get \d+ /i.test(text) || el.closest('.sr-only, [data-testid="trade-player-preview"]')) continue;
    if ([...el.children].some((c) => /give \d+/i.test(c.textContent))) continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const box = range.getBoundingClientRect(), y = (box.top + box.bottom) / 2;
    const clear = [box.left + 1, (box.left + box.right) / 2, box.right - 1]
      .every((x) => [box.top + 2, y, box.bottom - 2].every((at) => document.elementFromPoint(x, at) === el));
    // Nor do the words cover the offer, the title or Close (2 px of line spacing may meet).
    const over = [...panel.querySelectorAll('[data-testid="trade-player-preview"], .trade-title, [aria-label="Close"]')].filter((other) => {
      const r = document.createRange();
      r.selectNodeContents(other);
      const b = r.getBoundingClientRect();
      return Math.min(b.right, box.right) - Math.max(b.left, box.left) > 0 && Math.min(b.bottom, box.bottom) - Math.max(b.top, box.top) > 2;
    }).map((other) => other.textContent || "Close");
    found.push({ text, clear, over, inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      size: Number.parseFloat(getComputedStyle(el).fontSize) });
  }
  drawn.remove();
  return found;
});

async function promised(page, text, at) {
  const lines = await promises(page);
  assert.deepEqual(lines.map((l) => l.text), text ? [text] : [], `${at}: the amount shown in visible words`);
  for (const l of lines) assert.ok(l.clear && l.inside && l.over.length === 0 && l.size >= 12, `${at}: the words are whole, uncovered and readable ${JSON.stringify(l)}`);
}

// Every part of Close takes a tap (edge middles and a grid inside, clear of its round corners).
async function closeTaps(page, at) {
  const blocked = await panelFor(page).evaluate((panel) => {
    const close = panel.querySelector('[aria-label="Close"]'), b = close.getBoundingClientRect(), hits = [];
    for (const [x, y] of [[0.05, 0.5], [0.95, 0.5], [0.5, 0.05], [0.5, 0.95], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8], [0.2, 0.5], [0.5, 0.5]]) {
      const hit = document.elementFromPoint(b.left + b.width * x, b.top + b.height * y);
      if (!close.contains(hit)) hits.push([x, y, hit?.className]);
    }
    return hits;
  });
  assert.deepEqual(blocked, [], `${at}: nothing lies over Close`);
}

const hand = (page) => page.evaluate(() => ({ ...window.__emberisle.getState().state.players.find((p) => p.id === "p0").resources }));
const places = (page) => panelFor(page).evaluate((panel) => [panel, ...panel.querySelectorAll(".trade-resource, footer > button")].map((el) => {
  const b = el.getBoundingClientRect();
  return [b.left, b.top, b.width, b.height].map((n) => Math.round(n * 10) / 10);
}));

// A tap at the bank, and what it really moved.
async function settles(page, gave, got, at) {
  const before = await hand(page);
  await bankFor(page).click();
  await panelFor(page).waitFor({ state: "detached" });
  const after = await hand(page);
  const want = { ...before, clay: before.clay - gave };
  for (const [r, n] of Object.entries(got)) want[r] += n;
  assert.deepEqual(after, want, `${at}: the tap takes ${gave} brick, exactly what the words say`);
}

async function size(view) {
  const tag = `${view.width}x${view.height}`;
  const context = await browser.newContext({ viewport: { width: view.width, height: view.height }, reducedMotion: "reduce", ...(view.mouse ? {} : { hasTouch: true, isMobile: true }) });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => errors.push(`${tag}: ${error}`));
  page.on("console", (message) => message.type() === "error" && errors.push(`${tag}: ${message.text()}`));
  if (view.insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: view.insets });
  await page.goto(URL_ROOT);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle?.getState().state);

  for (const [dock, where, rate, label] of [[null, "Bank", 4, "Bank 4:1"], ["any", "Dock", 3, "Dock 3:1"], ["clay", "Dock", 2, "Brick dock 2:1"]]) {
    const at = `${tag} ${rate}:1`;
    await open(page, table(4, dock));
    await promised(page, null, `${at} with nothing picked`);
    await pick(page, "give", { clay: 1 });
    await promised(page, null, `${at} with no good to get`);
    const still = await places(page);
    await pick(page, "want", { grain: 1 });
    await promised(page, `${where}: give ${rate} brick, get 1 wheat`, at);
    assert.deepEqual(await places(page), still, `${at}: no token or button moves when the words come`);
    assert.equal(await panelFor(page).getByTestId("trade-player-preview").textContent(), "Give 1 brick · Get 1 wheat", `${at}: the offer to the table stays`);
    assert.equal(await bankFor(page).textContent(), label, `${at}: the button's own words stay`);
    await closeTaps(page, at);
    if (process.env.SHOTS && rate === 4) await page.screenshot({ path: `${process.env.SHOTS}/${tag}.png` });
    if (rate === 4) {
      await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
      await promised(page, `Bank: give 4 brick, get 1 wheat`, `${at} at 200% text`);
      await closeTaps(page, `${at} at 200% text`);
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }
    await settles(page, rate, { grain: 1 }, at);

    // One short of the rate: no promise, today's refusal.
    await open(page, table(rate - 1, dock));
    await pick(page, "give", { clay: 1 });
    await pick(page, "want", { grain: 1 });
    await promised(page, null, `${at} with ${rate - 1} brick`);
    assert.equal(await bankFor(page).textContent(), `${where} needs ${rate}`, `${at}: ${rate - 1} brick is refused in today's words`);
    assert.equal(await bankFor(page).isDisabled(), true, `${at}: and the button is off`);
  }

  // Two exchanges in one tap.
  await open(page, table(8, null));
  await pick(page, "give", { clay: 8 });
  await pick(page, "want", { grain: 2 });
  await promised(page, "Bank: give 8 brick, get 2 wheat", `${tag} twice the rate`);
  await settles(page, 8, { grain: 2 }, `${tag} twice the rate`);

  // A mixed Get at the exact price: the offer sentence already says it in full, so it is not said twice.
  await open(page, table(8, null));
  await pick(page, "give", { clay: 8 });
  await pick(page, "want", { grain: 1, ore: 1 });
  await promised(page, null, `${tag} mixed Get`);
  assert.equal(await panelFor(page).getByTestId("trade-player-preview").textContent(), "Give 8 brick · Get 1 wheat, 1 stone", `${tag}: the offer names a mixed Get in full`);
  await settles(page, 8, { grain: 1, ore: 1 }, `${tag} mixed Get`);

  // Pass and play: the sheet is the bank's only, with no offer sentence.
  await open(page, table(8, null), "hotseat");
  await pick(page, "give", { clay: 1 });
  await pick(page, "want", { grain: 1 });
  await promised(page, "Bank: give 4 brick, get 1 wheat", `${tag} pass and play`);
  await pick(page, "give", { clay: 7 });
  await pick(page, "want", { ore: 1 });
  await promised(page, "Bank: give 8 brick, get 1 wheat, 1 stone", `${tag} pass and play, mixed Get`);
  await settles(page, 8, { grain: 1, ore: 1 }, `${tag} pass and play`);
  await context.close();
  console.log(`${tag}: 4:1, 3:1 and 2:1 named and taken; one short refused; 200% text; twice the rate; mixed Get; pass and play`);
}

try {
  browser = await chromium.launch({ paintBoard: !!process.env.SHOTS });
  for (const view of VIEWS) await size(view);
  assert.deepEqual(errors, [], "zero page errors");
  console.log(`trade bank amount proof ok: ${VIEWS.length} sizes, zero page errors`);
} finally {
  await browser?.close();
  await vite.close();
}
