// #2165: the Table menu panel stays on the screen at large text. The root size is set to 100%, 150% and 200% of 16 px, as
// lobby-text-prove does. A practice game against three bots, the Table menu open:
// - at 320x568, 375x667 and 390x844, every size: the panel's left >= 0 and right <= innerWidth, it does not scroll
//   sideways, and every row's text, icon and choice sits inside the panel's sides;
// - at 100% the panel is 256 px wide here and at 852x393, and at every size a row's name and its value share one line (#3491).
// #2654 adds the Duo (890x626, 626x890, 678x466, 466x678) and 568x320 with safe-area insets, every size, every check.
// Run: npm run table-menu-text-prove. Screenshots to test-results/table-menu-text-*.png.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const cases = [
  ...[[320, 568], [375, 667], [390, 844]].flatMap(([width, height]) => [1, 1.5, 2].map((scale) => ({ width, height, scale }))),
  { width: 852, height: 393, scale: 1 },
  // #2654: the Duo (inner and outer, both ways) and the SE-class sideways phone, every text size, with their safe areas.
  // 320x568 already runs above; the SE has no notch, so it and 568x320 take no insets.
  ...[
    [890, 626, { top: 0, right: 0, bottom: 20, left: 0 }],
    [626, 890, { top: 0, right: 0, bottom: 20, left: 0 }],
    [678, 466, { top: 44, right: 0, bottom: 20, left: 0 }],
    [466, 678, { top: 0, right: 44, bottom: 20, left: 0 }],
    [568, 320, { top: 0, right: 0, bottom: 0, left: 0 }],
  ].flatMap(([width, height, insets]) => [1, 1.5, 2].map((scale) => ({ width, height, scale, insets }))),
];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
mkdirSync("test-results", { recursive: true });
const errors = [];
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };

async function practice(page) {
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.waitForFunction(() => window.__emberisle.getState().state);
  await page.evaluate(async () => {
    const game = window.__emberisle;
    const { createGame } = await import("/src/lib/game/board.ts");
    const st = createGame({ seed: 20261107, humans: [{ name: "Jarrod" }], bots: 3 });
    st.phase = "main";
    st.rollOff = null;
    st.current = st.players[0].id;
    st.seq++;
    game.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
  });
  await page.getByRole("button", { name: "Table menu" }).waitFor();
}

const measure = (page) =>
  page.evaluate(() => {
    const menu = document.getElementById("table-menu");
    const b = menu.getBoundingClientRect();
    const inner = { l: b.left + menu.clientLeft, r: b.left + menu.clientLeft + menu.clientWidth };
    // Every leaf a player reads or taps: the row buttons' icons and words, and the values at their right.
    const pastSides = [...menu.querySelectorAll("button, button > svg, .menu-value")]
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ el, r }) => r.left < inner.l - 0.5 || r.right > inner.r + 0.5 || (el.tagName === "BUTTON" && el.scrollWidth > el.clientWidth))
      .map(({ el, r }) => `${(el.getAttribute("aria-label") ?? el.textContent).trim() || el.tagName}@${Math.round(r.left)}..${Math.round(r.right)}`);
    // A name sits beside its value when it ends left of the value and the two share a vertical centre: Water, View and Board, and Sound.
    const values = [...menu.querySelectorAll(".menu-value")];
    const beside = values.length >= 4 && menu.querySelectorAll("[role=group] .menu-value").length >= 3 && values.every((el) => {
      const range = document.createRange();
      range.selectNodeContents([...el.parentElement.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()));
      const name = range.getBoundingClientRect(), value = el.getBoundingClientRect();
      return name.right <= value.left && Math.abs(name.top + name.height / 2 - (value.top + value.height / 2)) < 1;
    });
    return { beside, vw: innerWidth, l: Math.round(b.left), r: Math.round(b.right), w: Math.round(b.width), sideways: menu.scrollWidth - menu.clientWidth, pastSides };
  });

try {
  for (const { width, height, scale, insets } of cases) {
    const tag = `${width}x${height}@${scale * 100}%`;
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
    await page.getByRole("button", { name: "Table menu" }).click();
    await page.getByTestId("table-menu").waitFor();
    await page.waitForTimeout(300);
    const m = await measure(page);
    check(m.l >= 0 && m.r <= m.vw, `${tag}: panel ${m.l}..${m.r} inside 0..${m.vw}`);
    check(m.sideways <= 0, `${tag}: panel does not scroll sideways (${m.sideways} px)`);
    check(m.pastSides.length === 0, `${tag}: every row inside the panel's sides: ${m.pastSides.join(" | ")}`);
    if (scale === 1) {
      check(m.w === 256, `${tag}: panel is 256 px wide at 100% (${m.w})`);
      check(m.beside, `${tag}: at 100% each Water/View/Board label sits beside its choices`);
    }
    check(m.beside, `${tag}: each Sound/Water/View/Board name sits beside its value`);
    await page.screenshot({ path: `test-results/table-menu-text-${width}x${height}-${scale * 100}.png` });
    console.log(`${tag}: panel ${m.l}..${m.r} (${m.w} px) of ${m.vw}, sideways ${m.sideways}, past the sides: ${m.pastSides.length ? m.pastSides.join(" | ") : "none"}, names ${m.beside ? "beside" : "not beside"} their values`);
    await context.close();
  }
  check(errors.length === 0, `page errors: ${errors.join(" | ")}`);
  assert.equal(failures.length, 0, `${failures.length} Table menu text-size failures`);
  console.log("table-menu-text-prove: all passed");
} finally {
  await browser.close();
  await vite.close();
}
