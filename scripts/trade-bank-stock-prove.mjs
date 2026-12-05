// #2033 (for #2001, #1925): the trade sheet's one-tap Bank button needs the bank to hold every Get in full.
// A pile the bank cannot pay is refused and moves nothing (no half trade: one leg settled, the next refused), and a mixed Get
// with one kind above 1 sends count on that kind only. Real practice game at 390x844 with a 3:1 dock; zero page errors.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { createGame } from "../src/lib/game/board.ts";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { RESOURCES, RESOURCE_LABEL } from "../src/lib/game/types.ts";

const VIEW = { tag: "390x844", width: 390, height: 844, touch: true };

// A real game past setup, with the mock's hand: 2 wood, 1 brick, 2 sheep, 3 wheat, 1 stone. Every seat is human so no bot moves.
let base = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 11 });
for (let guard = 0; base.phase !== "roll"; guard++) {
  assert.ok(guard < 300, "real setup must reach the first roll");
  const result = applyAction(base, base.current, chooseBotAction(base, base.current));
  assert.equal(result.error, undefined, "setup bot action must be legal");
  base = result.state;
}
base.players.sort((a, b) => a.id.localeCompare(b.id));
base.phase = "main";
base.current = "p0";
base.dice = [3, 4];
for (const vertex of base.vertices) vertex.harbor = null;
for (const player of base.players) {
  player.kind = "human";
  player.resources = Object.fromEntries(RESOURCES.map((resource) => [resource, 0]));
}
Object.assign(base.players[0].resources, { timber: 2, clay: 1, wool: 2, grain: 3, ore: 1 });
for (const resource of RESOURCES) base.bank[resource] = 19 - base.players.reduce((count, player) => count + player.resources[resource], 0);

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const URL_ROOT = `http://127.0.0.1:${vite.httpServer.address().port}/`;
let browser;
const errors = [];

const panelFor = (page) => page.getByTestId("trade-panel");
const more = (page, side, r) => panelFor(page).getByRole("button", { name: `More ${RESOURCE_LABEL[r]} to ${side}`, exact: true });
const bankFor = (page) => panelFor(page).locator(".trade-bank");

async function load(page, mode = "ai", game = base) {
  await page.evaluate(() => window.__emberisle.getState().goTitle());
  await page.getByRole("button", { name: "Play with bots", exact: true }).waitFor();
  await page.evaluate(async ([game, mode]) => {
    const api = window.__emberisle;
    api.getState().startAi();
    api.setState({ state: game, localId: "p0", mode, tradeOpen: false, buildMode: "none", pendingPlace: null,
      peeking: true, spectator: false, offer: null, declined: [], tradeOutcome: null, tradeTaker: null,
      error: null, announcement: null, toast: null, net: null });
    const { useLocalNeeds } = await import("/src/components/game/need-state.ts");
    useLocalNeeds.setState({}, true);
    window.__sheetOriginal ??= { dispatch: api.getState().dispatch, askTable: api.getState().askTable };
    window.__sheetSent = [];
    api.setState({
      dispatch: (...args) => { window.__sheetSent.push({ kind: "dispatch", action: args[0] }); return window.__sheetOriginal.dispatch(...args); },
      askTable: (...args) => { window.__sheetSent.push({ kind: "askTable", bags: structuredClone(args) }); return window.__sheetOriginal.askTable(...args); },
    });
  }, [game, mode]);
  await page.getByRole("button", { name: "Trade", exact: true }).waitFor();
}

async function open(page) {
  await page.getByRole("button", { name: "Trade", exact: true }).click();
  await panelFor(page).waitFor();
  await more(page, "give", "timber").waitFor();
}

async function change(page, patch) {
  await page.evaluate((patch) => {
    const api = window.__emberisle;
    const game = structuredClone(api.getState().state);
    if (patch.hand) Object.assign(game.players.find((player) => player.id === "p0").resources, patch.hand);
    if (patch.bank) Object.assign(game.bank, patch.bank);
    if (patch.rate) {
      for (const vertex of game.vertices) vertex.harbor = null;
      const owned = game.vertices.filter((vertex) => vertex.building?.playerId === "p0");
      if (patch.rate <= 3) owned[0].harbor = "any";
      if (patch.rate === 2) owned[1].harbor = patch.dock;
    }
    api.setState({ state: game });
  }, patch);
}
async function pile(page, give, want) {
  for (const [resource, n] of Object.entries(give)) for (let i = 0; i < n; i++) await more(page, "give", resource).click();
  for (const [resource, n] of Object.entries(want)) for (let i = 0; i < n; i++) await more(page, "want", resource).click();
}

async function prepare(page, bank = {}) {
  await load(page);
  await change(page, { rate: 3, hand: { timber: 0, clay: 0, wool: 0, grain: 9, ore: 0 }, bank });
  await open(page);
}

const read = (page) => page.evaluate(() => {
  const s = window.__emberisle.getState();
  const me = s.state.players.find((p) => p.id === "p0");
  return { hand: { ...me.resources }, bank: { ...s.state.bank }, log: s.state.log.slice(), seq: s.state.seq, sent: window.__sheetSent, open: s.tradeOpen };
});

// The button is disabled; a forced press changes nothing, sends nothing, and leaves the sheet open.
async function refused(page, why) {
  assert.equal(await bankFor(page).isDisabled(), true, `${why}: the Bank button is disabled`);
  const before = await read(page);
  await bankFor(page).click({ force: true });
  const after = await read(page);
  assert.deepEqual(after.sent, [], `${why}: nothing is sent`);
  assert.deepEqual([after.hand, after.bank, after.seq, after.log.length], [before.hand, before.bank, before.seq, before.log.length], `${why}: hand, bank and log are unchanged`);
  assert.equal(after.open, true, `${why}: the sheet stays open`);
}

try {
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const context = await browser.newContext({ viewport: { width: VIEW.width, height: VIEW.height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.__touch = true;
  page.setDefaultTimeout(20_000);
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Bank stock proof");
    localStorage.setItem("emberisle-chat-open", "0");
  });
  await page.goto(URL_ROOT);
  await page.waitForFunction(() => window.__emberisle);

  // 1. A mixed Get where one kind is out of stock: no half trade.
  await prepare(page, { ore: 0 });
  await pile(page, { grain: 6 }, { wool: 1, ore: 1 });
  await refused(page, "6 wheat for 1 sheep and 1 stone with no stone in the bank");
  console.log("mixed Get with an empty kind: refused, nothing moved");

  // 2. One kind, asked for more than the bank holds.
  await prepare(page, { wool: 1 });
  await pile(page, { grain: 6 }, { wool: 2 });
  await refused(page, "6 wheat for 2 sheep with 1 sheep in the bank");
  console.log("two of a kind with one left: refused, nothing moved");

  // 3. Same piles with enough stock settle, so the refusals above are the stock and nothing else.
  await prepare(page, { wool: 2, ore: 1 });
  await pile(page, { grain: 9 }, { wool: 2, ore: 1 });
  assert.equal(await bankFor(page).isEnabled(), true, "9 wheat for 2 sheep and 1 stone is enabled when the bank holds them");
  const mix = await read(page);
  await bankFor(page).click();
  await panelFor(page).waitFor({ state: "detached" });
  const done = await read(page);
  assert.deepEqual(done.sent, [
    { kind: "dispatch", action: { type: "bankTrade", give: "grain", want: "wool", count: 2 } },
    { kind: "dispatch", action: { type: "bankTrade", give: "grain", want: "ore" } },
  ], "count 2 goes on sheep only; stone carries no count");
  assert.deepEqual(done.hand, { ...mix.hand, grain: mix.hand.grain - 9, wool: mix.hand.wool + 2, ore: mix.hand.ore + 1 }, "9 wheat leaves, 2 sheep and 1 stone arrive");
  assert.deepEqual([done.bank.wool, done.bank.ore, done.bank.grain], [0, 0, mix.bank.grain + 9], "the bank pays 2 sheep and 1 stone and takes 9 wheat");
  assert.equal(done.seq, mix.seq + 2, "two actions settle");
  assert.equal(done.open, false, "the sheet closes");
  console.log("9 wheat for 2 sheep and 1 stone with stock: count on sheep only, settled");

  assert.deepEqual(errors, [], "zero page errors");
  console.log("trade bank stock proof ok: 390x844; out-of-stock kind refused whole, short count refused, stocked mixed Get settles with count on one kind, zero page errors");
} finally {
  await browser?.close();
  await vite.close();
}
