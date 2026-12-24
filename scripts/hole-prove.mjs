// #625: the declared hole (`playHole`, what the island is fitted to) covers the HUD's persistent footprint. On a phone, at rest and in
// each in-play phase (roll, main, robber, setup), every side of the live hole (`__isle.liveInsets()`, what the chrome around the canvas
// leaves right now) is no bigger than the declared one (`__isle.insets()`), across a width sweep: upright 320-440 px (every pixel
// from 375 to 410, around TRAY_WRAP_MAX, where the main phase's action row stops taking two lines by rule), sideways 667-956 px. A side where the live hole is
// bigger is a place the HUD covers a corner. Run: npm run hole-prove
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8141;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const failures = [];
const frames = (page, n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);
// Waits until the declared hole, the live insets and the HUD stack box have held the same values for 4 frames in a row (10 s ceiling), instead of a fixed 150 ms.
// The predicate is synchronous on purpose: an async one returns a Promise, which is truthy, so the wait would end on the first poll.
const settled = (page) => page.waitForFunction(() => {
  const r = document.querySelector("[data-hud-stack]")?.getBoundingClientRect();
  const sig = JSON.stringify([window.__isle.liveInsets(), window.__isle.insets(), r && [r.left, r.right, r.top, r.bottom]]);
  const q = window.__holeSettled;
  if (!q || q.sig !== sig) { window.__holeSettled = { sig, n: 0 }; return false; }
  return ++q.n >= 4;
}, null, { timeout: 10_000, polling: "raf" });
const PHASES = ["roll", "main", "robber", "setupSettle", "setupRoad"];
let code = 0;
try {
  // The CSS that forces and forbids the wrap must break at the same width the fit declares.
  const { TRAY_WRAP_MAX } = await (await vite.ssrLoadModule("/src/lib/scene/mobile-fit.ts"));
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  if (!css.includes(`(max-width: ${TRAY_WRAP_MAX}px) { .action-utilities > .tray-end`) || !css.includes(`(min-width: ${TRAY_WRAP_MAX + 1}px) { .action-utilities { flex-wrap: nowrap`)) throw new Error(`styles.css does not break the action row at TRAY_WRAP_MAX (${TRAY_WRAP_MAX})`);
  console.log(`ok   styles.css breaks the action row at ${TRAY_WRAP_MAX} px, as the fit declares`);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: STEP_MS });
  await page.getByRole("button", { name: "Pass and play" }).click();
  await page.waitForFunction(() => window.__emberisle?.getState().state && window.__isle.lastState, null, { timeout: STEP_MS });
  await page.evaluate(() => { const g = window.__emberisle; while (g.getState().state.phase === "rollOff") g.getState().dispatch({ type: "roll" }); });
  await page.waitForFunction(() => !document.querySelector('[data-testid="banner"]'), null, { timeout: STEP_MS });

  const sizes = [];
  for (let w = 320; w <= 440; w += w === 370 ? 5 : (w >= 375 && w <= 410 ? 1 : 10)) sizes.push([w, 800]);
  sizes.push([440, 800], [440, 956]);
  for (const w of [667, 740, 800, 844, 896, 932, 956]) sizes.push([w, 390]);
  sizes.push([956, 440], [956, 410]);
  let checked = 0;
  for (const [w, h] of sizes) {
    await page.setViewportSize({ width: w, height: h });
    // #776: My fortunes joins Trade's row only while a fortune is held, so each phase is read with and without one.
    for (const [ph, held] of PHASES.flatMap((ph) => [[ph, 0], [ph, 1]])) {
      await page.evaluate(([ph, held]) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.current = st.players[0].id;
        st.phase = ph;
        st.dice = [3, 5];
        st.seq++;
        for (const p of st.players) { p.resources = { timber: 4, clay: 3, wool: 2, grain: 5, ore: 2 }; p.hidden = { ...p.hidden, plenty: held }; }
        g.setState({ state: st, localId: st.current, banner: null, error: null });
      }, [ph, held]);
      await frames(page, 6);
      await settled(page);
      const m = await page.evaluate(() => ({ live: window.__isle.liveInsets(), hole: window.__isle.insets() }));
      const over = ["top", "right", "bottom", "left"].filter((k) => m.live[k] > m.hole[k] + 0.5);
      checked++;
      if (over.length) {
        failures.push(`${w}x${h} ${ph} held ${held}`);
        console.log(`FAIL ${w}x${h} ${ph} held ${held}: live ${JSON.stringify(m.live)} over declared ${JSON.stringify(m.hole)} on ${over.join(", ")}`);
      }
    }
  }

  const safeCases = [
    { w: 390, h: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
    { w: 844, h: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
    { w: 440, h: 956, insets: { top: 62, right: 0, bottom: 34, left: 0 } },
    { w: 956, h: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
  ];
  let safeTopGrew = false;
  for (const { w, h, insets } of safeCases) {
    await page.setViewportSize({ width: w, height: h });
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    for (const [ph, held] of PHASES.flatMap((ph) => [[ph, 0], [ph, 1]])) {
      await page.evaluate(([ph, held]) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.current = st.players[0].id;
        st.phase = ph;
        st.dice = [3, 5];
        st.seq++;
        for (const p of st.players) { p.resources = { timber: 4, clay: 3, wool: 2, grain: 5, ore: 2 }; p.hidden = { ...p.hidden, plenty: held }; }
        g.setState({ state: st, localId: st.current, banner: null, error: null });
      }, [ph, held]);
      await frames(page, 6);
      await settled(page);
      const m = await page.evaluate(() => ({ live: window.__isle.liveInsets(), hole: window.__isle.insets() }));
      if (insets.left > 0 && (m.hole.left < 284 + Math.max(0, insets.left - 12) || m.hole.right < 12 + insets.right)) throw new Error(`safe-area landscape side overrides did not take effect: ${JSON.stringify(m.hole)}`);
      if (insets.top > 0 && m.hole.top > 68) safeTopGrew = true;
      const over = ["top", "right", "bottom", "left"].filter((k) => m.live[k] > m.hole[k] + 0.5);
      checked++;
      if (over.length) {
        failures.push(`${w}x${h} safe ${ph} held ${held}`);
        console.log(`FAIL ${w}x${h} safe ${ph} held ${held}: live ${JSON.stringify(m.live)} over declared ${JSON.stringify(m.hole)} on ${over.join(", ")}`);
      }
    }
  }
  // Owner 2026-12-01 ("Buttons should be on right side since im right handed"): the table menu's Side choice puts the
  // sideways column on the right. The declared hole mirrors (284 + max(0, inset - 12) on the column side, 12 plus the
  // inset on the open side), the column's stack sits at the right edge, the live hole stays inside the declared one,
  // and the choice is on the root for styles.css.
  await page.evaluate(() => window.__emberisle.getState().setControlsSide("right"));
  const rightCases = [
    { w: 667, h: 375, insets: {} },
    { w: 844, h: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
    { w: 678, h: 466, insets: { top: 44, right: 0, bottom: 0, left: 0 } },
    { w: 890, h: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  ];
  for (const { w, h, insets } of rightCases) {
    await page.setViewportSize({ width: w, height: h });
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
    for (const [ph, held] of PHASES.flatMap((ph) => [[ph, 0], [ph, 1]])) {
      await page.evaluate(([ph, held]) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.current = st.players[0].id;
        st.phase = ph;
        st.dice = [3, 5];
        st.seq++;
        for (const p of st.players) { p.resources = { timber: 4, clay: 3, wool: 2, grain: 5, ore: 2 }; p.hidden = { ...p.hidden, plenty: held }; }
        g.setState({ state: st, localId: st.current, banner: null, error: null });
      }, [ph, held]);
      await frames(page, 6);
      await settled(page);
      const m = await page.evaluate(() => {
        const r = document.querySelector("[data-hud-stack]").getBoundingClientRect();
        return { live: window.__isle.liveInsets(), hole: window.__isle.insets(), stack: { left: r.left, right: r.right }, root: document.documentElement.dataset.controls };
      });
      const [L, R] = [insets.left ?? 0, insets.right ?? 0];
      const over = ["top", "right", "bottom", "left"].filter((k) => m.live[k] > m.hole[k] + 0.5);
      checked++;
      if (m.root !== "right") failures.push(`${w}x${h} right ${ph}: root data-controls is ${m.root}`);
      if (m.hole.right !== 284 + Math.max(0, R - 12) || m.hole.left !== 12 + L) failures.push(`${w}x${h} right ${ph}: declared hole not mirrored ${JSON.stringify(m.hole)}`);
      if (Math.abs(m.stack.right - (w - Math.max(12, R))) > 1 || m.stack.left < w / 2) failures.push(`${w}x${h} right ${ph}: column not at the right edge ${JSON.stringify(m.stack)}`);
      if (over.length) {
        failures.push(`${w}x${h} right ${ph} held ${held}`);
        console.log(`FAIL ${w}x${h} right ${ph} held ${held}: live ${JSON.stringify(m.live)} over declared ${JSON.stringify(m.hole)} on ${over.join(", ")}`);
      }
    }
    console.log(`ok   ${w}x${h} controls on the right: hole mirrored, column at the right edge`);
  }
  // #2030 (owner card 2026-12-03, "A sideways only"): on the opened iPhone Duo sideways (890x626) the seat strip and the
  // menu sit in one row over the column, inside its width, so the declared hole starts 12 px from the top on the island's
  // side and the live hole stays inside it. A sideways phone (844x390) and the folded Duo sideways (678x466, under
  // TALL_COLUMN) keep the full-width strip and the 68 px top. Both sides of the Side choice.
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
  for (const side of ["right", "left"]) {
    await page.evaluate((s) => window.__emberisle.getState().setControlsSide(s), side);
    for (const { w, h, tall } of [{ w: 890, h: 626, tall: true }, { w: 844, h: 390, tall: false }, { w: 678, h: 466, tall: false }]) {
      await page.setViewportSize({ width: w, height: h });
      await frames(page, 6);
      await settled(page);
      const m = await page.evaluate(() => {
        const box = (el) => el && (({ left, right, top, bottom }) => ({ left, right, top, bottom }))(el.getBoundingClientRect());
        return { head: box(document.querySelector("[data-head=column]")), strip: box(document.querySelector("[data-testid=seat-strip]")), stack: box(document.querySelector("[data-hud-stack]")), hole: window.__isle.insets(), live: window.__isle.liveInsets() };
      });
      const tag = `${w}x${h} ${side}`;
      checked++;
      if (tall) {
        if (!m.head) failures.push(`${tag}: the header row is not over the column`);
        else if (m.head.left < m.stack.left - 0.5 || m.head.right > m.stack.right + 0.5) failures.push(`${tag}: header row ${JSON.stringify(m.head)} outside the column ${JSON.stringify(m.stack)}`);
        if (m.strip.left < m.stack.left - 0.5 || m.strip.right > m.stack.right + 0.5) failures.push(`${tag}: seat strip ${JSON.stringify(m.strip)} outside the column`);
        if (m.hole.top !== 12) failures.push(`${tag}: declared hole top ${m.hole.top}, want 12`);
      } else {
        if (m.head) failures.push(`${tag}: the header row moved over the column on a short screen`);
        if (m.hole.top < 68) failures.push(`${tag}: declared hole top ${m.hole.top}, want 68 or more`);
      }
      const over = ["top", "right", "bottom", "left"].filter((k) => m.live[k] > m.hole[k] + 0.5);
      if (over.length) failures.push(`${tag} head: live ${JSON.stringify(m.live)} over declared ${JSON.stringify(m.hole)} on ${over.join(", ")}`);
      console.log(`ok   ${tag}: header ${tall ? "over the column, hole top 12" : "across the top, hole top " + m.hole.top}`);
    }
  }
  await page.evaluate(() => window.__emberisle.getState().setControlsSide("left"));
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
  if (!safeTopGrew) throw new Error("safe-area override top did not take effect");
  console.log(`${checked} size/phase pairs: live hole inside the declared hole on every side except ${failures.length}`);
  if (errors.length) throw new Error(`console errors:\n${errors.join("\n")}`);
  if (failures.length) throw new Error(`${failures.length} pair(s) over`);
  console.log("hole-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
