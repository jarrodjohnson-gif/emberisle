// #459: the turn banner must not move when the status line (data-testid="banner") appears or clears.
// Records the turn banner's bounding box with the line set, cleared and set again, at 1280x720, 390x844, 844x390 and
// 667x375 (touch; the last two put the HUD in a left column, #422), plus the Duo, SE and small-phone sizes (890x626,
// 626x890, 678x466, 466x678 with insets; 568x320 and 320x568 with none), with and without prefers-reduced-motion; every edge
// stays within 1 px, and the status line never overlaps the turn banner or the hand. At 667x375 with a 44 px notch each side
// (and a 21 px home bar), a long roll line stays inside the safe area. Zero console errors.
// At 568x320 with 150% text, and at 667x375 and 852x393 with 200% text (#2827), no insets, the match-point line beside the
// column is on screen with every word inside its card; 667x375 is checked with the column on either side.
// #2828: the same at 150% and 200% text at five sideways sizes, where the line's text stops growing at 21 px on a 30 px line. At
// 568x320 and 200%, a long roll-off line takes the column's empty middle, on screen and over none of the column's rows.
// Run: npm run banner-stable-prove
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8101;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const failures = [];
const check = (ok, what, data) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what} ${JSON.stringify(data)}`);
  if (!ok) failures.push(what);
};
let code = 0;
try {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 390, height: 844, touch: true },
    { width: 844, height: 390, touch: true },
    { width: 667, height: 375, touch: true },
    { width: 667, height: 375, touch: true, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
    { width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { width: 626, height: 890, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
    { width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
    { width: 568, height: 320, touch: true },
    { width: 320, height: 568, touch: true },
  ]) {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const tag = `${viewport.width}x${viewport.height}${viewport.insets ? " notched" : ""} ${reducedMotion === "reduce" ? "reduced motion" : "motion"}`;
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, reducedMotion, hasTouch: !!viewport.touch, isMobile: !!viewport.touch });
      if (viewport.insets) await (await page.context().newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: viewport.insets });
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.getByRole("button", { name: "Join", exact: true }).waitFor();
      await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
      await page.waitForFunction(() => window.__emberisle?.getState().state);
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.phase = "main";
        st.current = st.players[0].id;
        st.dice = [3, 4];
        st.players[0].resources = { timber: 2, clay: 1, wool: 1, grain: 1, ore: 0 };
        st.seq += 1;
        g.setState({ state: st, banner: null, buildMode: "none", pendingSteal: null, error: null });
      });
      await page.getByTestId("turn-banner").waitFor();
      const setBanner = async (text) => {
        await page.evaluate((t) => window.__emberisle.setState({ banner: t }), text);
        if (text) await page.getByTestId("banner").waitFor();
        else await page.getByTestId("banner").waitFor({ state: "detached" });
        // Past the 200 ms fade, and two frames so layout has settled.
        await page.waitForTimeout(300);
        return page.evaluate(() => {
          const r = document.querySelector('[data-testid="turn-banner"]').getBoundingClientRect();
          const pill = document.querySelector('[data-testid="banner"]')?.getBoundingClientRect();
          const hand = document.querySelector('[data-testid="hand-dock"]')?.getBoundingClientRect();
          const meets = (a, b) => !!a && !!b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          return { x: r.x, y: r.y, w: r.width, h: r.height, over: meets(pill, r) || meets(pill, hand), pillLeft: pill?.left, pillRight: pill?.right };
        });
      };
      const cleared = await setBanner(null);
      // The longest kind of roll line: who rolled, and two goods gained.
      const shown = await setBanner("Seat 2's roll · Seat 2 gains 1 timber and 1 clay · Seat 3 gains 2 wool");
      const clearedAgain = await setBanner(null);
      const same = (a, b) => ["x", "y", "w", "h"].every((k) => Math.abs(a[k] - b[k]) <= 1);
      check(same(cleared, shown), `${tag}: turn banner box unchanged when the status line appears`, { cleared, shown });
      check(same(shown, clearedAgain), `${tag}: turn banner box unchanged when the status line clears`, { shown, clearedAgain });
      check(!shown.over, `${tag}: the status line covers neither the turn banner nor the hand`, shown);
      const safe = viewport.insets ?? { left: 0, right: 0 };
      check(shown.pillLeft >= safe.left && shown.pillRight <= viewport.width - safe.right, `${tag}: the status line stays inside the safe area`, { left: shown.pillLeft, right: shown.pillRight, safeRight: viewport.width - safe.right });
      await page.close();
    }
  }
  // #2827: the room beside the column does not shrink as the text grows.
  for (const { width, height, text, side } of [
    { width: 568, height: 320, text: 150, side: "left" },
    { width: 667, height: 375, text: 200, side: "left" },
    { width: 667, height: 375, text: 200, side: "right" },
    { width: 852, height: 393, text: 200, side: "left" },
    { width: 568, height: 320, text: 200, side: "left" },
    { width: 667, height: 375, text: 150, side: "left" },
    { width: 678, height: 466, text: 150, side: "left" },
    { width: 678, height: 466, text: 200, side: "left" },
    { width: 852, height: 393, text: 150, side: "left" },
    { width: 956, height: 440, text: 150, side: "left" },
    { width: 956, height: 440, text: 200, side: "left" },
  ]) {
    const tag = `${width}x${height} at ${text}% text, column on the ${side}`;
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", hasTouch: true, isMobile: true });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.getByRole("button", { name: "Join", exact: true }).waitFor();
    await page.evaluate(({ text, side }) => {
      document.documentElement.style.fontSize = `${(16 * text) / 100}px`;
      window.__emberisle.getState().setControlsSide(side);
      window.__emberisle.getState().startHotseat(4);
    }, { text, side });
    await page.waitForFunction(() => window.__emberisle.getState().state);
    await page.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      st.phase = "main";
      st.dice = [3, 4];
      st.seq += 1;
      g.setState({ state: st, banner: "Ember reached 9 points — one to win" });
    });
    await page.getByTestId("banner").waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))));
    const m = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="banner"]');
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = (r) => ({ left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) });
      return { card: box(el.getBoundingClientRect()), words: box(range.getBoundingClientRect()), column: box(document.querySelector("[data-hud-stack]").getBoundingClientRect()) };
    });
    const { card, words, column } = m;
    check(side === "left" ? card.left >= column.right : card.right <= column.left, `${tag}: control: the status line sits beside the column`, m);
    check(card.left >= 0 && card.top >= 0 && card.right <= width && card.bottom <= height, `${tag}: the status line is on screen`, card);
    check(words.left >= card.left && words.right <= card.right && words.top >= card.top && words.bottom <= card.bottom, `${tag}: every word is inside its card`, { card, words });
    const type = await page.getByTestId("banner").evaluate((el) => `${getComputedStyle(el).fontSize}/${getComputedStyle(el).lineHeight}`);
    check(type === "21px/30px", `${tag}: #2828: the status line's text stops at 21 px on a 30 px line`, type);
    if (width === 568 && text === 200) {
      const long = await page.evaluate(async () => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.phase = "setupSettle";
        st.dice = null;
        st.seq += 1;
        g.setState({ state: st, banner: "Seat 4 rolls a 3. · Ember places first, then Seat 4, Seat 2, and Seat 3." });
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const box = (r) => ({ left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) });
        const el = document.querySelector('[data-testid="banner"]');
        const card = box(el.getBoundingClientRect());
        const rows = [...document.querySelectorAll("[data-hud-stack] > *:not(.hud-gap)")].map((n) => box(n.getBoundingClientRect())).filter((r) => r.bottom > r.top);
        return { card, column: box(document.querySelector("[data-hud-stack]").getBoundingClientRect()), cut: el.scrollHeight - el.clientHeight,
          // The banner may use the 8 px between the gap and the next row (styles.css, #2395).
          under: rows.filter((r) => r.left < card.right && card.left < r.right && r.top < card.bottom && card.top < r.bottom) };
      });
      check(long.card.left >= long.column.left && long.card.right <= long.column.right, `${tag}: #2828: a long roll-off line sits in the column's middle`, long);
      check(long.card.bottom <= height && long.under.length === 0 && long.cut <= 0, `${tag}: #2828: that line is whole, on screen and over none of the column's rows`, long);
    }
    await page.close();
  }
  check(errors.length === 0, "zero console errors", errors);
  if (failures.length) throw new Error(`${failures.length} check(s) failed`);
  console.log("banner-stable-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
