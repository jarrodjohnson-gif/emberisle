// #2170: the phone seat sheet stays on the screen at large text. The root size is set to 100%, 150% and 200% of 16 px, as
// lobby-text-prove does. A practice game in the main phase on your turn, opened by tapping a seat chip:
// - at 320x568 and 568x320, every size: the sheet's left >= 0 and right <= innerWidth, it does not scroll sideways, every
//   fact, each unbreakable piece of "Your fortunes" and the ledger sit inside its sides, and each button, scrolled into
//   view, is fully inside the screen;
// - at 150% and 200% there the facts stack, and each value is nearer its own label than the next label;
// - at 100% the facts keep two columns (each value beside its label) here and at 390x844 and 852x393.
// Run: npm run seat-menu-text-prove. Screenshots of the own seat, its facts and then "Your fortunes" scrolled to the top, to test-results/seat-menu-text-*.png.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const cases = [
  ...[[320, 568], [568, 320]].flatMap(([width, height]) => [1, 1.5, 2].map((scale) => ({ width, height, scale }))),
  { width: 390, height: 844, scale: 1 },
  { width: 852, height: 393, scale: 1 },
  // #2653: the Duo inner and outer screens both ways, with their safe areas (320x568 and 568x320 above have no notch).
  { width: 890, height: 626, scale: 1, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 626, height: 890, scale: 1, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, scale: 1, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, scale: 1, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
mkdirSync("test-results", { recursive: true });
const errors = [];
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };

// You (on turn, holding all five fortune kinds, the monopoly new this turn, so "Your fortunes" is at its longest) against three bots.
async function practice(page) {
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.waitForFunction(() => window.__emberisle.getState().state);
  await page.evaluate(async () => {
    const game = window.__emberisle;
    const { createGame } = await import("/src/lib/game/board.ts");
    const st = createGame({ seed: 20261107, humans: [{ name: "Jarrod" }], bots: 3 });
    st.players[0].hidden = { knight: 1, road: 1, plenty: 1, monopoly: 1, vp: 1 };
    st.players[0].boughtThisTurn = { knight: 0, road: 0, plenty: 0, monopoly: 1, vp: 0 };
    st.phase = "main";
    st.rollOff = null;
    st.current = st.players[0].id;
    st.seq++;
    game.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
  });
  await page.locator('[data-menu-trigger="p0"]').waitFor();
}

const measure = (page) =>
  page.evaluate(() => {
    const menu = document.querySelector('[data-testid="player-menu"]');
    const r = (el) => { const b = el.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom) }; };
    const name = (el) => (el.getAttribute("aria-label") ?? el.textContent).trim();
    const m = r(menu);
    const inner = { l: m.l + menu.clientLeft, r: m.l + menu.clientLeft + menu.clientWidth };
    const pastSides = [...menu.querySelectorAll('[data-testid="menu-facts"] dt, [data-testid="menu-facts"] dd, [data-testid="menu-facts"] dd span, [data-testid="score-breakdown"] dt, [data-testid="score-breakdown"] dd')]
      .map((el) => ({ el, b: r(el) }))
      .filter(({ b }) => b.l < inner.l - 0.5 || b.r > inner.r + 0.5)
      .map(({ el, b }) => `${name(el)}@${b.l}..${b.r}`);
    // A value sits beside its label when it shares the label's top.
    const pairs = [...menu.querySelectorAll('[data-testid="menu-facts"] dt')].map((dt) => [r(dt), r(dt.nextElementSibling)]);
    const besideLabel = pairs.every(([dt, dd]) => dd.t === dt.t && dd.l > dt.r);
    // Stacked, a fact reads as a pair when its value is nearer its own label than the next label.
    const stacked = pairs.every(([dt, dd]) => dd.t >= dt.b);
    const within = pairs.map(([dt, dd]) => dd.t - dt.b);
    const between = pairs.slice(1).map(([dt], i) => dt.t - pairs[i][1].b);
    const buttons = [...menu.querySelectorAll("button")].map((el) => {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
      const b = r(el);
      return { name: name(el), ...b, inside: b.l >= 0 && b.r <= innerWidth && b.t >= 0 && b.b <= innerHeight };
    });
    const scroller = menu.querySelector('[data-testid="menu-scroll"]');
    scroller.scrollTop = 0;
    // The widest piece of "Your fortunes" that cannot wrap, against the room its value has.
    const fortunes = [...menu.querySelectorAll('[data-testid="menu-facts"] dt')].find((dt) => dt.textContent === "Your fortunes")?.nextElementSibling;
    const pieces = fortunes ? [...fortunes.querySelectorAll("span")].map((el) => `${el.textContent} ${Math.round(el.getBoundingClientRect().width)}`) : [];
    const room = fortunes ? Math.round(fortunes.getBoundingClientRect().width) : null;
    return { vw: innerWidth, menu: m, sideways: scroller.scrollWidth - scroller.clientWidth, pastSides, besideLabel, stacked, within, between, buttons, pieces, room };
  });

try {
  for (const { width, height, scale, insets } of cases) {
    const tag = `${width}x${height}@${scale * 100}%`;
    const file = `${width}x${height}-${scale * 100}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
    const page = await context.newPage();
    if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
    page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
    await page.addInitScript(() => localStorage.setItem("emberisle-name", "Jarrod"));
    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);
    await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
    await practice(page);
    await page.waitForTimeout(500);

    for (const [id, label] of [["p0", "own seat"], ["p1", "bot"]]) {
      await page.locator(`[data-menu-trigger="${id}"]`).click();
      await page.getByTestId("player-menu").waitFor();
      await page.waitForTimeout(300);
      const m = await measure(page);
      const at = `${tag} ${label}`;
      check(m.menu.l >= 0 && m.menu.r <= m.vw, `${at}: sheet ${m.menu.l}..${m.menu.r} inside 0..${m.vw}`);
      check(m.sideways <= 1, `${at}: sheet does not scroll sideways (${m.sideways} px)`);
      check(m.pastSides.length === 0, `${at}: facts and ledger inside the sheet's sides: ${m.pastSides.join(" | ")}`);
      check(m.buttons.length > 0 && m.buttons.every((b) => b.inside), `${at}: every button inside the screen: ${JSON.stringify(m.buttons)}`);
      if (scale === 1) check(m.besideLabel, `${at}: at 100% each fact's value sits beside its label`);
      if (m.stacked) check(Math.min(...m.between) > Math.max(...m.within), `${at}: stacked, each value is nearer its own label (${m.within.join(",")} px) than the next label (${m.between.join(",")} px)`);
      if (scale > 1 && width < 600) check(m.stacked, `${at}: the facts stack`);
      if (id === "p0") {
        // The sheet only: scrollIntoView would also scroll the page once the sheet reaches its end.
        const toTop = (el) => { const menu = el.closest('[data-testid="menu-scroll"]'); menu.scrollTop += el.getBoundingClientRect().top - menu.getBoundingClientRect().top - menu.clientTop; };
        await page.getByTestId("menu-facts").evaluate(toTop);
        await page.screenshot({ path: `test-results/seat-menu-text-${file}.png` });
        await page.locator('[data-testid="menu-facts"] dt', { hasText: "Your fortunes" }).evaluate(toTop);
        await page.screenshot({ path: `test-results/seat-menu-text-${file}-fortunes.png` });
      }
      console.log(`${at}: sheet ${m.menu.l}..${m.menu.r} of ${m.vw}, sideways ${m.sideways}, values ${m.besideLabel ? "beside labels" : `under labels (label to value ${m.within.join(",")} px, value to next label ${m.between.join(",")} px)`}; ${m.buttons.map((b) => `${b.name} ${b.l}..${b.r}`).join(", ")}${m.room === null ? "" : `; fortunes in ${m.room} px: ${m.pieces.join(" | ")}`}`);
      await page.keyboard.press("Escape");
      await page.getByTestId("player-menu").waitFor({ state: "detached" });
    }
    await context.close();
  }
  check(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  assert.equal(failures.length, 0, `${failures.length} seat sheet text-size failures`);
  console.log("seat-menu-text-prove: all passed");
} finally {
  await browser.close();
  await vite.close();
}
