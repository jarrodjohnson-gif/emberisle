// #2284: at 150% and 200% text the sideways phone column keeps the hand, End turn and Roll in reach. The header grows with the
// text, and the column's rows grew too: at 568x320 and 200% the hand sat wholly under the pinned End turn row, and a held
// fortune ran off the column's side. A practice game holding every good, the root size set as hand-text-prove does,
// in seven states (your turn with dice, your turn with a fortune, Roll, Roll with a fortune, another seat's turn after its roll,
// that seat's trade offer to answer, a discard):
// - with no scrolling the hand is whole and above End turn, and End turn and Roll are whole and on top;
// - with no scrolling an offer's words are whole, clear of the hand's cards and their -1/+2 tags, and No and Yes are whole and on top;
// - every button's words fit inside it;
// - every other control in the column can be scrolled to where it is whole and on top, clear of End turn;
// - nothing shows through under End turn at any scroll position;
// - at 100% the column and its rows sit exactly where they did.
// Run: npm run hud-column-text-prove [-- <folder for screenshots>].
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/hud-column-text";
mkdirSync(SHOTS, { recursive: true });
// At 100%, read on main before the change: [stack top, stack bottom, hand top, hand bottom, End turn's row top] on your turn.
const SIZES = [
  // #2910: End turn's row is 44 px here (its top was 250), so the Build row fits between the hand and it.
  { width: 568, height: 320, at100: [68, 308, 144, 208, 254] },
  { width: 667, height: 375, at100: [68, 363, 148, 212, 305] },
  { width: 852, height: 393, insets: { top: 0, right: 59, bottom: 21, left: 59 }, at100: [70, 372, 150, 214, 314] },
  { width: 956, height: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 }, at100: [117, 419, 197, 261, 361] },
  // The iPhone Duo sideways: the outer screen with its 44 px top inset, and the inner screen with its home bar.
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 }, at100: [144, 446, 224, 288, 388] },
  { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 }, at100: [280, 606, 360, 448, 548] },
];
const STATES = ["main-dice", "main", "roll", "roll-fortune", "wait", "offer", "discard"];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };

// Runs in the page. `whole` is inside the column's box and the screen on all four sides, and above the pinned row (End turn's, or an
// offer's answers) unless it is in it.
const measure = () => {
  const stack = document.querySelector("[data-hud-stack]");
  const box = stack.getBoundingClientRect();
  const foot = stack.querySelector(".trade-answers") ?? stack.querySelector(":scope > .end-footer");
  const floor = (el) => Math.min(innerHeight, foot && !foot.contains(el) ? foot.getBoundingClientRect().top : box.bottom);
  const spot = (el) => {
    const r = el.getBoundingClientRect();
    const whole = r.height > 0 && r.top >= box.top - 0.5 && r.bottom <= floor(el) + 0.5 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5;
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return { whole, top: !!hit && (el === hit || el.contains(hit)), at: [r.left, r.top, r.right, r.bottom].map(Math.round) };
  };
  const named = (text) => [...stack.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const rest = {};
  for (const [name, el] of [["hand", stack.querySelector('[data-testid="hand-dock"]')], ["End turn", named("End turn")], ["Roll", named("Roll")], ["No", named("No")], ["Yes", named("Yes")]]) {
    if (el && el.getBoundingClientRect().height) rest[name] = spot(el);
  }
  // An offer's words, line by line, against the hand's cards and the tags that stand over them, before any scrolling.
  const covered = [];
  const line = stack.querySelector(".trade-line");
  if (line) {
    const range = document.createRange();
    range.selectNodeContents(line);
    const over = [...stack.querySelectorAll('[data-testid="hand-dock"] [role="button"], [data-testid="offer-delta"]')].map((el) => [el, el.getBoundingClientRect()]);
    for (const t of range.getClientRects()) {
      if (t.top < box.top - 0.5 || t.bottom > floor(line) + 0.5) covered.push(`a line at ${Math.round(t.top)}-${Math.round(t.bottom)} is cut off`);
      for (const [el, r] of over) {
        if (r.left < t.right && r.right > t.left && r.top < t.bottom && r.bottom > t.top) covered.push(`a line at ${Math.round(t.top)}-${Math.round(t.bottom)} is under ${el.getAttribute("aria-label") || el.textContent.trim()} at ${Math.round(r.top)}`);
      }
    }
  }
  const scrolled = [];
  for (const el of stack.querySelectorAll('button, [data-testid="hand-dock"] [role="button"], [data-testid="my-numbers"]')) {
    if (!el.getBoundingClientRect().height) continue;
    if (!foot?.contains(el)) {
      const r = el.getBoundingClientRect();
      stack.scrollTop += (r.top + r.bottom) / 2 - (box.top + floor(el)) / 2;
    }
    scrolled.push({ name: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24) || el.dataset.testid, scroll: Math.round(stack.scrollTop), ...spot(el) });
  }
  // Each button's words stay inside it, and Build's ready mark stays off its word.
  const spill = [];
  for (const b of stack.querySelectorAll("button")) {
    const words = [...b.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
    if (!words.length) continue;
    const range = document.createRange();
    range.setStartBefore(words[0]);
    range.setEndAfter(words.at(-1));
    const t = range.getBoundingClientRect(), r = b.getBoundingClientRect();
    if (t.left < r.left - 0.5 || t.right > r.right + 0.5) spill.push(`${b.textContent.trim()} runs out of its button (${Math.round(t.left)}-${Math.round(t.right)} in ${Math.round(r.left)}-${Math.round(r.right)})`);
    const mark = b.querySelector(".build-ready-mark")?.getBoundingClientRect();
    // The word's own height, 15 px in its 22 px line, starts 4 px down.
    if (mark && mark.left < t.right - 1 && mark.bottom > t.top + 4) spill.push(`the ready mark covers ${b.textContent.trim()}`);
  }
  stack.scrollTop = 0;
  const y = (el) => el && el.getBoundingClientRect();
  const hand = y(stack.querySelector('[data-testid="hand-dock"]'));
  return {
    rest, scrolled, spill, covered, words: line?.textContent, shown: stack.clientHeight, content: stack.scrollHeight,
    rows: [box.top, box.bottom, hand?.top, hand?.bottom, y(foot)?.top].map((n) => n === undefined ? null : Math.round(n)),
    strip: foot?.matches(".end-footer") ? { x: box.left + 20, y: y(foot).bottom + 1, width: box.width - 40, height: box.bottom - y(foot).bottom - 2 } : null,
    max: stack.scrollHeight - stack.clientHeight,
  };
};

const run = async ({ width, height, insets, at100 }) => {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
  const page = await context.newPage();
  if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  page.on("pageerror", (e) => errors.push(`${width}x${height}: ${e.message}`));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Jarrod");
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  });
  await page.goto(url);
  await page.waitForFunction(() => !!window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.waitForFunction(() => window.__emberisle.getState().state);
  for (const state of STATES) {
    await page.evaluate(async (state) => {
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: 3 });
      const me = st.players[0];
      me.resources = { timber: 12, clay: 10, wool: 11, grain: 13, ore: 10 };
      // A fortune in some states only, so the rows with and without its button are both measured.
      if (state === "main" || state === "roll-fortune") me.hidden[Object.keys(me.hidden)[0]] = 1;
      // Two buildings, so the seat's numbers have chips.
      for (const v of st.vertices.filter((v) => v.hexes.length === 3).slice(0, 2)) v.building = { playerId: me.id, kind: "outpost" };
      st.phase = state.startsWith("roll") ? "roll" : state === "discard" ? "discard" : "main";
      if (state === "main-dice" || state === "wait" || state === "offer") st.dice = [3, 5];
      if (state === "discard") st.discardNeeded = { [me.id]: 28 };
      st.rollOff = null;
      st.current = st.players[state === "wait" || state === "offer" ? 1 : 0].id;
      st.seq++;
      const offer = state === "offer" ? { tradeId: "column-offer", from: st.current, fromName: st.players[1].name, give: { clay: 2, wool: 1 }, want: { timber: 1, ore: 2 }, until: null } : null;
      window.__emberisle.setState({ offer, declined: [], state: st, localId: me.id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
    }, state);
    await page.getByTestId(state === "discard" ? "discard-pick" : "hand-dock").waitFor();
    // The +N tabs over the cards leave after 3 s.
    await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'));
    for (const scale of [1, 1.5, 2]) {
      const tag = `${width}x${height} ${scale * 100}% ${state}`;
      await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * scale);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await page.evaluate(measure);
      const says = (o) => JSON.stringify(o);
      console.log(`${tag}: column ${m.shown}/${m.content}; ${Object.entries(m.rest).map(([k, v]) => `${k} ${v.at[1]}-${v.at[3]}`).join(", ")}; ${m.scrolled.length} controls`);
      const wants = state.startsWith("main") ? ["hand", "End turn"] : state.startsWith("roll") ? ["hand", "Roll"] : state === "wait" ? ["hand"] : state === "offer" ? ["No", "Yes"] : [];
      for (const name of wants) check(m.rest[name]?.whole && m.rest[name].top, `${tag}: ${name} is whole and on top with no scrolling ${says(m.rest[name])}`);
      // The numbers, plus: main 5 cards, Build, Trade, (the fortune), End turn; roll 5 cards and Roll; wait 5 cards; an offer 5 cards, No and Yes and no numbers; discard its confirm at least.
      const least = { "main-dice": 9, main: 10, roll: 7, "roll-fortune": 8, wait: 6, offer: 7, discard: 7 }[state];
      check(m.scrolled.length >= least, `${tag}: found ${m.scrolled.length} controls, wants ${least} (${m.scrolled.map((s) => s.name).join(", ")})`);
      for (const s of m.scrolled) check(s.whole && s.top, `${tag}: ${s.name} can be scrolled into the clear ${says(s)}`);
      if (state === "offer") check(/give 1 .+, 2 .+get 2 .+, 1 /.test(m.words ?? ""), `${tag}: the offer names its goods (${m.words})`);
      for (const s of m.covered) check(false, `${tag}: the offer's words: ${s}`);
      for (const s of m.spill) check(false, `${tag}: ${s}`);
      if (scale === 1 && state === "main-dice") assert.deepEqual(m.rows, at100, `${tag}: the column and its rows sit where they did`);
      if (m.strip && m.max > 0) {
        // The strip under End turn is one flat colour at the top, middle and end of the scroll.
        for (const part of [0, 0.5, 1]) {
          await page.evaluate((y) => { document.querySelector("[data-hud-stack]").scrollTop = y; }, m.max * part);
          const png = (await page.screenshot({ clip: m.strip })).toString("base64");
          const spread = await page.evaluate(async (png) => {
            const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
            const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
            c.drawImage(img, 0, 0);
            const d = c.getImageData(0, 0, img.width, img.height).data;
            let lo = 255, hi = 0;
            for (let i = 0; i < d.length; i++) if (i % 4 < 3) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
            return hi - lo;
          }, png);
          check(spread <= 8, `${tag}: nothing shows under End turn at scroll ${Math.round(m.max * part)} (spread ${spread})`);
        }
        await page.evaluate(() => { document.querySelector("[data-hud-stack]").scrollTop = 0; });
      }
      await page.screenshot({ path: path.join(SHOTS, `${width}x${height}-${state}-${scale * 100}.png`) });
    }
  }
  await context.close();
};

try {
  // Two sizes at a time: most of each run is waiting for the +N tabs to leave.
  for (let i = 0; i < SIZES.length; i += 2) await Promise.all(SIZES.slice(i, i + 2).map(run));
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log("hud-column-text-prove: PASS");
} finally {
  await browser.close();
  await vite.close();
}
