// #3428 (docs/design/sheets-home.md): every sheet at the table has one look, and upright it covers the tray. On an iPhone
// (390x844), a small phone (320x568) and an upright iPad (820x1180), by touch, for Build, Trade, a counter-offer, Costs,
// How to play, Game log, Fortunes and a player's card:
// 1. The sheet's left, right and bottom edges are the tray's within 1 px, and it ends 8 px or more under the seats and the menu.
// 2. The backdrop is rgba(20, 50, 54, 0.28) over the whole screen, and the sheet is #fbfdfc with 22 px corners, all four.
// 3. The title is 20/26 px at weight 600. Close is 44 px, at the title's height, and its cross ends 16 px from the sheet's edge.
// 4. Build, Costs and Fortunes show the hand's five counts under the title, and the others do not. The row is left out only
//    where the sheet would scroll with it. Build, Trade, the counter-offer and Costs never scroll at these sizes.
// 5. A tap outside closes the sheet and changes nothing else: on the island, on another player's seat and on the menu button.
// 6. In Trade and the counter-offer every Get word stays inside its token's outline, picked or not. (CI's DejaVu Sans is
//    wider than a phone's font: in Inter the same words have 3 px or more to spare.)
// Run: npm run sheet-look-prove   (-- --engine webkit: the same in Safari's engine; -- --size 390x844: one size of the three)
import assert from "node:assert/strict";
import { chromium, webkit } from "./proof-browser.mjs";
import { sheetAtRest } from "./sheet-at-rest.mjs";
import { createServer } from "vite";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const ENGINE = arg("--engine") ?? "chromium";
assert.ok(["chromium", "webkit"].includes(ENGINE), `--engine ${ENGINE}: chromium or webkit`);
// Safe-area insets can be set in Chromium only.
const SIZES = [
  { tag: "390x844", width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { tag: "320x568", width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { tag: "820x1180", width: 820, height: 1180, insets: { top: 24, right: 0, bottom: 20, left: 0 } },
].filter((v) => !arg("--size") || v.tag === arg("--size"));
assert.ok(SIZES.length, `--size ${arg("--size")}: 390x844, 320x568 or 820x1180`);
const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await (ENGINE === "webkit" ? webkit.launch() : chromium.launch({ paintBoard: false }));
const errors = [];
let code = 0;

const HAND = { timber: 4, clay: 3, wool: 2, grain: 5, ore: 1 };
// An online table on your turn, with goods and Fortunes to spend. The seats are people, so no bot moves under the proof.
const table = async (hand) => {
  const { createGame } = await import("/src/lib/game/board.ts");
  const st = createGame({ seed: 20261227, humans: ["Ember", "Tide", "Pine", "Dune"].map((name) => ({ name })), bots: 0 });
  st.players.forEach((p) => {
    p.resources = { ...hand };
    p.hidden = { knight: 1, road: 0, plenty: 1, monopoly: 0, vp: 0 };
  });
  Object.assign(st, { phase: "main", rollOff: null, current: "p0", dice: [3, 5], turn: 5, seq: 20 });
  const seats = st.players.map((p, i) => ({ id: `s${i}`, pid: p.id, name: p.name, color: p.color, ready: true, connected: true, bot: false }));
  window.__acts = 0;
  window.__emberisle.setState({
    screen: "play", mode: "online", code: "K7QP", seatId: "s0", localId: "p0", spectator: false, isHost: true, state: st, seats,
    net: { say() {}, act: () => (window.__acts++, true), close() {}, ttt() {}, answerTurnExtension() {} },
    legal: { outpost: [], path: [], stronghold: [], wayfarer: [] }, banner: null, error: null, unread: 0, chatDraft: "", chat: [],
    gameLog: Array.from({ length: 8 }, (_, i) => ({ at: Date.now() - 90000 + i * 500, text: `Tide rolled ${(i % 11) + 2}!` })),
  });
};
const ask = () =>
  window.__emberisle.setState((s) => ({
    state: { ...s.state, current: "p1", seq: s.state.seq + 1 },
    offer: { tradeId: "t1", from: "p1", fromName: "Tide", give: { wool: 2 }, want: { ore: 1 }, until: null, counter: true }, declined: [],
  }));

const fromMenu = (name) => async (page) => {
  await page.getByRole("button", { name: "Table menu", exact: true }).tap();
  await page.getByTestId("table-menu").getByRole("button", { name }).tap();
};
// `goods`: shows the five counts. `whole`: never scrolls.
const SHEETS = [
  { name: "Build", sheet: '[data-testid="build-list"]', open: (page) => page.getByTestId("build-open").tap(), goods: true, whole: true },
  { name: "Trade", sheet: '[data-testid="trade-panel"]', open: (page) => page.locator("[data-hud-stack]").getByRole("button", { name: "Trade", exact: true }).tap(), whole: true },
  { name: "Costs", sheet: '[data-testid="cost-card"]', open: fromMenu(/^Costs/), goods: true, whole: true },
  { name: "How to play", sheet: '[aria-labelledby="howto-title"] > div', open: fromMenu(/^How to play/) },
  { name: "Game log", sheet: '[data-testid="game-log"]', open: fromMenu(/^Game log/) },
  { name: "Fortunes", sheet: '[data-testid="fortune-tray"]', open: (page) => page.getByTestId("fortunes-button").tap(), goods: true },
  { name: "Player card", sheet: '[data-testid="player-menu"]', open: (page) => page.locator('[data-menu-trigger="p0"]').tap() },
  { name: "Counter", sheet: '[data-testid="counter-panel"]', open: (page) => page.getByRole("button", { name: /^Counter/ }).tap(), whole: true, asked: true },
];

const look = (sel) => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const sheet = document.querySelector(sel), wash = sheet.parentElement, cs = getComputedStyle(sheet), ws = getComputedStyle(wash);
  const title = sheet.querySelector('h2, [data-testid="menu-seat"]'), ts = getComputedStyle(title), close = sheet.querySelector('button[aria-label="Close"]');
  const goods = sheet.querySelector('[data-testid="sheet-goods"]');
  const scrolls = [sheet, ...sheet.querySelectorAll("*")].filter((el) => ["auto", "scroll"].includes(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1);
  return {
    box: box(sheet), wash: box(wash), washColour: ws.backgroundColor, washBlur: ws.backdropFilter,
    fill: cs.backgroundColor, corners: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius],
    tray: box(document.querySelector("[data-hud-stack]")),
    head: Math.max(...[...document.querySelectorAll('[data-menu-trigger], button[aria-label="Table menu"]')].map((el) => el.getBoundingClientRect().bottom)),
    title: [ts.fontSize, ts.lineHeight, ts.fontWeight], titleBox: box(title), close: box(close), cross: box(close.querySelector("svg")),
    goods: goods && goods.checkVisibility() ? [...goods.querySelectorAll("[data-good]")].map((el) => [el.dataset.good, el.querySelector("b").textContent, box(el)]) : null,
    scrolls: scrolls.map((el) => el.dataset.testid ?? el.className ?? el.tagName),
  };
};
// The room between each Get word and the inside of its token's outline, with the token as it is and as picked (2 px outline).
const getWords = () => [...document.querySelectorAll(".trade-side-want")].flatMap((token) => {
  const word = [...token.querySelector(".trade-add").childNodes].find((n) => n.textContent.trim() && n.nodeName.toLowerCase() !== "svg");
  const was = token.hasAttribute("data-selected"), range = document.createRange();
  range.selectNodeContents(word);
  const rooms = [false, true].map((picked) => {
    token.toggleAttribute("data-selected", picked);
    const t = token.getBoundingClientRect(), w = range.getBoundingClientRect(), line = picked ? 2 : 1;
    return { word: word.textContent, picked, width: w.width, room: Math.min(w.left - t.left, t.right - w.right) - line };
  });
  token.toggleAttribute("data-selected", was);
  return rooms;
});
const world = () => {
  const s = window.__emberisle.getState();
  return JSON.stringify({ state: s.state, buildMode: s.buildMode, menuFor: s.menuFor, tradeOpen: s.tradeOpen, offer: s.offer, chatOpen: s.chatOpen, acts: window.__acts, sheets: document.querySelectorAll('[role="dialog"], [data-testid="player-menu"]').length });
};
const near = (a, b, by = 1) => Math.abs(a - b) <= by;

try {
  for (const v of SIZES) {
    for (const s of SHEETS) {
      const at = `${v.tag} ${s.name}`;
      const context = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`${at}: ${e}`));
      if (ENGINE === "chromium") await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
      await page.goto(url);
      await page.waitForFunction(() => window.__emberisle);
      await page.evaluate(table, HAND);
      if (s.asked) await page.evaluate(ask);
      await page.locator("[data-hud-stack]").waitFor();
      const before = await page.evaluate(world);
      const sheet = page.locator(s.sheet);
      const open = async () => {
        await s.open(page);
        await sheet.waitFor();
        // The goods of Trade and Counter load with the first of the two.
        if (/Trade|Counter/.test(s.name)) await sheet.locator(".trade-resource").nth(9).waitFor();
        await sheetAtRest(sheet);
      };
      await open();
      const m = await page.evaluate(look, s.sheet);

      for (const side of ["left", "right", "bottom"]) assert.ok(near(m.box[side], m.tray[side]), `${at}: the sheet's ${side} edge ${m.box[side]} is the tray's ${m.tray[side]}`);
      assert.ok(m.box.top >= m.head + 7, `${at}: the sheet's top ${m.box.top} is 8 px or more under the seats and the menu, which end at ${m.head}`);

      assert.equal(m.washColour, "rgba(20, 50, 54, 0.28)", `${at}: the one backdrop`);
      assert.ok(near(m.wash.left, 0) && near(m.wash.top, 0) && near(m.wash.right, v.width) && near(m.wash.bottom, v.height), `${at}: the backdrop covers the screen ${JSON.stringify(m.wash)}`);
      assert.equal(m.fill, "rgb(251, 253, 252)", `${at}: the tray's surface`);
      assert.deepEqual(m.corners, ["22px", "22px", "22px", "22px"], `${at}: 22 px corners`);

      assert.deepEqual(m.title, ["20px", "26px", "600"], `${at}: the title is 20/26 at weight 600`);
      assert.ok(near(m.close.width, 44, 0.5) && near(m.close.height, 44, 0.5), `${at}: Close is 44 px ${JSON.stringify(m.close)}`);
      assert.ok(near((m.close.top + m.close.bottom) / 2, (m.titleBox.top + m.titleBox.bottom) / 2, 2), `${at}: Close is level with the title`);
      assert.ok(near(m.box.right - m.cross.right, 16), `${at}: Close's cross ends 16 px from the sheet's edge, got ${m.box.right - m.cross.right}`);

      if (s.goods) {
        assert.ok(m.goods, `${at}: the goods row shows`);
        assert.deepEqual(Object.fromEntries(m.goods.map(([good, count]) => [good, Number(count)])), HAND, `${at}: the five counts are the hand's`);
        for (const [good, , b] of m.goods) assert.ok(b.top >= m.titleBox.bottom && b.left >= m.box.left && b.right <= m.box.right && b.bottom <= m.box.bottom, `${at}: ${good} is whole, under the title ${JSON.stringify(b)}`);
      } else assert.equal(m.goods, null, `${at}: no goods row`);
      if (s.whole) assert.deepEqual(m.scrolls, [], `${at}: the sheet does not scroll`);

      if (/Trade|Counter/.test(s.name)) {
        const words = await page.evaluate(getWords);
        assert.ok(words.length === 10 && words.every((w) => w.width > 10), `${at}: the five Get words, picked and not ${JSON.stringify(words)}`);
        for (const w of words) assert.ok(w.room >= 0, `${at}: "${w.word}"${w.picked ? ", picked," : ""} stays inside its outline, room ${w.room} px`);
      }

      const spots = await page.evaluate(() => {
        const mid = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
        return { "another seat": mid(document.querySelector('[data-menu-trigger="p2"]')), "the menu button": mid(document.querySelector('button[aria-label="Table menu"]')) };
      });
      spots["the island"] = [v.width / 2, (m.head + m.box.top) / 2];
      for (const [where, [x, y]] of Object.entries(spots)) {
        await page.touchscreen.tap(x, y);
        await sheet.waitFor({ state: "detached" });
        await page.waitForTimeout(100);
        assert.equal(await page.evaluate(world), before, `${at}: a tap on ${where} closes the sheet and changes nothing else`);
        await open();
      }
      await context.close();
      console.log(`${at}: left ${m.box.left}, right ${m.box.right}, bottom ${m.box.bottom} (the tray's), top ${m.box.top}; goods ${m.goods ? m.goods.map((g) => g[1]).join(" ") : "none"}; ${m.scrolls.length ? "its body scrolls" : "whole"}`);
    }
  }
  assert.deepEqual(errors, [], "no page errors");
  console.log(`sheet-look-prove: PASS (${ENGINE})`);
} catch (error) {
  console.error(error);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
