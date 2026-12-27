// #2166: the hand's goods cards stay 44 px targets at large text. The root size is set to 100%, 150% and 200% of 16 px, as
// lobby-text-prove does. A practice game in the main phase on your turn, holding every good, on phones held sideways, the
// iPhone Duo both ways and the smallest upright phone:
// - every hand card (role="button") is at least 44 px wide and 44 px tall (Apple HIG: 44 pt targets);
// - the hand dock and its tray do not scroll sideways, and the five cards sit inside the tray.
// Run: npm run hand-text-prove. Screenshots of the screen and of the hand alone to test-results/hand-text-*.png.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SIZES = [[568, 320], [667, 375], [852, 393], [956, 440], [678, 466], [890, 626], [320, 568]];
const cases = [
  ...SIZES.flatMap(([width, height]) => [1, 1.5, 2].map((scale) => ({ width, height, scale }))),
  { width: 375, height: 667, scale: 1 },
  { width: 390, height: 844, scale: 1 },
  // #2684: the iPhone Duo outer screen sideways has a 44 px top inset; the inner screen sideways has the 20 px bottom home bar.
  ...[1, 1.5, 2].flatMap((scale) => [
    { width: 678, height: 466, scale, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
    { width: 890, height: 626, scale, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  ]),
  // The Duo held upright, with the safe-area insets Apple's inner and outer screens report (#2651). The sideways Duo sizes are above (#2684), the
  // SE and the smallest phone are in SIZES.
  ...[[626, 890, { top: 0, right: 0, bottom: 20, left: 0 }], [466, 678, { top: 0, right: 44, bottom: 20, left: 0 }]].flatMap(([width, height, insets]) =>
    [1, 1.5, 2].map((scale) => ({ width, height, scale, insets }))),
];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
mkdirSync("test-results", { recursive: true });
const errors = [];
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };

// You, on turn in the main phase with two-digit counts of every good, against three bots.
async function practice(page) {
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.waitForFunction(() => window.__emberisle.getState().state);
  await page.evaluate(async () => {
    const game = window.__emberisle;
    const { createGame } = await import("/src/lib/game/board.ts");
    const st = createGame({ seed: 20261213, humans: [{ name: "Jarrod" }], bots: 3 });
    st.players[0].resources = { timber: 12, clay: 10, wool: 11, grain: 13, ore: 10 };
    st.phase = "main";
    st.rollOff = null;
    st.current = st.players[0].id;
    st.seq++;
    game.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
  });
  await page.getByTestId("hand-dock").waitFor();
}

const measure = (page) =>
  page.evaluate(() => {
    const dock = document.querySelector('[data-testid="hand-dock"]');
    const tray = dock.querySelector(".goods-tray");
    const t = tray.getBoundingClientRect();
    const cards = [...dock.querySelectorAll('[role="button"][data-testid^="resource-"]')].map((el) => {
      const b = el.getBoundingClientRect();
      return { name: el.title, w: Math.round(b.width * 100) / 100, h: Math.round(b.height * 100) / 100, inside: b.left >= t.left - 0.5 && b.right <= t.right + 0.5 };
    });
    return { cards, dock: dock.scrollWidth - dock.clientWidth, tray: tray.scrollWidth - tray.clientWidth };
  });

try {
  for (const { width, height, scale, insets } of cases) {
    const tag = `${width}x${height}@${scale * 100}%${insets ? " inset" : ""}`;
    const shotTag = `${width}x${height}${insets ? "-inset" : ""}-${scale * 100}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
    page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
    await page.addInitScript(() => {
      localStorage.setItem("emberisle-name", "Jarrod");
      localStorage.setItem("emberisle-first-game-coach", '"done"');
    });
    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);
    await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
    await practice(page);
    // Dealing the hand from nothing fires each card's gain cue; measure and capture the cards at rest.
    await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'));
    await page.waitForTimeout(500);
    const m = await measure(page);
    check(m.cards.length === 5, `${tag}: five hand cards (${m.cards.length})`);
    for (const c of m.cards) check(c.w >= 44 && c.h >= 44, `${tag}: ${c.name} card ${c.w}x${c.h} is at least 44x44`);
    check(m.cards.every((c) => c.inside), `${tag}: every card inside the tray`);
    check(m.dock <= 0 && m.tray <= 0, `${tag}: hand does not scroll sideways (dock ${m.dock} px, tray ${m.tray} px)`);
    console.log(`${tag}: cards ${m.cards.map((c) => `${c.w}x${c.h}`).join(" ")}; sideways dock ${m.dock}, tray ${m.tray}`);
    // At large text the HUD stack scrolls and the hand can sit below its fold, so bring it into view for the screenshots.
    await page.getByTestId("hand-dock").evaluate((el) => el.scrollIntoView({ block: "nearest" }));
    await page.screenshot({ path: `test-results/hand-text-${shotTag}.png` });
    await page.getByTestId("hand-dock").screenshot({ path: `test-results/hand-text-${shotTag}-hand.png` });
    await context.close();
  }
  check(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  assert.equal(failures.length, 0, `${failures.length} hand text-size failures`);
  console.log("hand-text-prove: all passed");
} finally {
  await browser.close();
  await vite.close();
}
