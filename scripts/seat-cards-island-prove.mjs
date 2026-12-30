// #2984: at large text no seat card reaches into the room kept clear for the island. Four seats, your main phase, on a computer
// (1280x720, 1440x900, 1024x768: the seat rail) and a sideways phone (956x440, 568x320: the seat strip), at 100%, 125%, 150%
// and 200% of 16 px, the text size changed in place as a browser's setting changes it. Every time:
// - every seat card's box stays outside the declared hole (`__isle.insets()`), and so do the strip row's other buttons;
// - the island is fitted to that hole (`--hole-*`, which only a refit writes);
// - no text in a seat card is smaller than it is at 100%, and no line needs more of its box than there;
// - at 100% the hole is the one it was before; on a phone it is that at every text size;
// - opening a player's menu does not move the hole;
// - zero console errors.
// `__isle.liveInsets()` is not used: it only counts chrome within 16 px of an edge, and the HUD's own margin is 18 px at 150%.
// And (#2988) the browser's own text setting: see BROWSER below.
// Run: npm run seat-cards-island-prove. Port from VITE_PORT, default 8531. Screenshots to test-results/seat-cards-island-*.png.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8531;
const STEP_MS = 120_000;
const RAIL = { top: 68, right: 312, bottom: 168, left: 216 };
const STRIP = { top: 68, right: 12, bottom: 12, left: 284 };
const VIEWS = [
  { width: 1280, height: 720, at100: RAIL },
  { width: 1440, height: 900, at100: RAIL },
  { width: 1024, height: 768, at100: RAIL },
  { width: 956, height: 440, touch: true, at100: STRIP },
  { width: 568, height: 320, touch: true, at100: STRIP },
];
const SCALES = [1, 1.25, 1.5, 2];
mkdirSync("test-results", { recursive: true });

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

let oks = 0;
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (ok) oks++;
  else fails.push(name);
};

// Still for three frames: every seat card's box, the declared hole and the one the island is fitted to.
const still = (page) =>
  page.waitForFunction(
    () => {
      const boxes = [...document.querySelectorAll(".seat-card")].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); });
      const shell = document.querySelector("canvas").parentElement;
      const sig = JSON.stringify([boxes, window.__isle.insets(), shell.style.getPropertyValue("--hole-left"), shell.style.getPropertyValue("--hole-top")]);
      const was = window.__stillSig;
      window.__stillSig = { sig, n: was?.sig === sig ? was.n + 1 : 0 };
      return window.__stillSig.n >= 3;
    },
    undefined,
    { timeout: STEP_MS, polling: "raf" },
  );

const measure = (page) =>
  page.evaluate(() => {
    const hole = window.__isle.insets();
    const inHole = (b) => b.width > 0 && b.right > hole.left + 0.5 && b.left < innerWidth - hole.right - 0.5 && b.bottom > hole.top + 0.5 && b.top < innerHeight - hole.bottom - 0.5;
    const strip = document.querySelector('[data-testid="seat-strip"]');
    const parts = [...document.querySelectorAll(".seat-card"), ...(strip ? strip.parentElement.querySelectorAll('[aria-label="Table menu"]') : [])];
    const shell = document.querySelector("canvas").parentElement;
    const texts = {};
    // A line's text against its box, in fractions of a pixel (scrollWidth is rounded): over 1 is cut with an ellipsis.
    const wide = (line) => { const r = document.createRange(); r.selectNodeContents(line); return r.getBoundingClientRect().width; };
    for (const card of document.querySelectorAll(".seat-card")) {
      let i = 0;
      const walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode()); ) {
        const el = n.parentElement;
        if (!n.textContent.trim() || !el.checkVisibility() || el.closest(".sr-only")) continue;
        const line = el.closest(".truncate");
        texts[`${card.dataset.testid} ${i++}`] = { px: parseFloat(getComputedStyle(el).fontSize), need: line ? wide(line) / line.getBoundingClientRect().width : 0 };
      }
    }
    return {
      hole,
      fitted: Object.fromEntries(Object.keys(hole).map((k) => [k, parseFloat(shell.style.getPropertyValue(`--hole-${k}`))])),
      cards: document.querySelectorAll(".seat-card").length,
      reach: strip ? Math.max(...parts.map((e) => e.getBoundingClientRect().bottom)) : Math.max(...parts.map((e) => e.getBoundingClientRect().right)),
      over: parts.filter((e) => inHole(e.getBoundingClientRect())).map((e) => e.dataset.testid || e.getAttribute("aria-label")),
      texts,
    };
  });

const same = (a, b) => Object.keys(a).every((k) => Math.abs(a[k] - b[k]) < 0.01);

for (const { width, height, touch = false, at100 } of VIEWS) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Jarrod");
    localStorage.setItem("emberisle-water", "simple");
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle);
  await page.evaluate(async () => {
    const { createGame } = await import("/src/lib/game/board.ts");
    window.__emberisle.getState().startHotseat(4);
    const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: 3 });
    st.rollOff = null;
    st.phase = "main";
    st.current = st.players[0].id;
    st.players[0].resources = { timber: 3, clay: 3, wool: 2, grain: 2, ore: 2 };
    st.players[1].resources = { timber: 3, clay: 3, wool: 2, grain: 2, ore: 2 };
    st.players[1].hidden.knight = 1;
    window.__emberisle.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, gameLog: [] });
  });
  await page.locator(".seat-card").nth(3).waitFor();
  let base;
  for (const scale of SCALES) {
    const name = `${width}x${height}@${scale * 100}%`;
    await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * scale);
    await still(page);
    const m = await measure(page);
    base ??= m;
    check(`${name}: ${m.cards} seat cards stay out of the island's room`, m.cards === 4 && m.over.length === 0, { reach: Math.round(m.reach), hole: m.hole, over: m.over });
    check(`${name}: the island is fitted to that room`, same(m.hole, m.fitted), same(m.hole, m.fitted) ? undefined : m.fitted);
    const worse = Object.keys(base.texts).filter((k) => !m.texts[k] || m.texts[k].px < base.texts[k].px || m.texts[k].need > Math.max(1, base.texts[k].need) + 0.01);
    check(`${name}: seat text is no smaller and no more cut off than at 100%`, worse.length === 0, worse.length ? worse.map((k) => [k, base.texts[k], m.texts[k]]) : undefined);
    if (scale === 1 || touch) check(`${name}: the room is the one declared at 100% before #2984`, same(at100, m.hole), same(at100, m.hole) ? undefined : m.hole);
    await page.screenshot({ path: `test-results/seat-cards-island-${width}x${height}-${scale * 100}.png` });
    await page.locator("[data-menu-trigger]").nth(1).click();
    await page.locator('[data-menu-trigger][aria-expanded="true"]').waitFor();
    await still(page);
    const open = await measure(page);
    check(`${name}: an open player menu does not move it`, same(m.hole, open.hole) && same(m.hole, open.fitted));
    await page.evaluate(() => window.__emberisle.getState().openMenu(null));
    await page.locator('[data-menu-trigger][aria-expanded="true"]').waitFor({ state: "detached" });
  }
  check(`${width}x${height}: no console errors`, errors.length === 0, errors.length ? errors : undefined);
  await context.close();
}

// #2988: a browser's own text setting, which also moves media queries (rem there follows it; a style on <html> does not).
// One card per seat shows wholly inside the window, as the rail or, where the window is narrower than 48 of those rem or too short, the strip; the
// island's room matches it. Set before the page loads, then changed back and again in the open page.
const BROWSER = [
  { width: 1024, height: 768, seats: 4, scale: 1.5, kind: "strip" },
  { width: 1024, height: 768, seats: 4, scale: 2, kind: "strip" },
  { width: 1280, height: 720, seats: 4, scale: 1.5, kind: "rail" },
  { width: 1280, height: 720, seats: 4, scale: 2, kind: "strip" },
  { width: 1024, height: 600, seats: 4, scale: 2, kind: "strip" },
  { width: 1280, height: 500, seats: 6, scale: 2, kind: "strip" },
];
for (const { width, height, seats, scale, kind } of BROWSER) {
  const name = `${width}x${height} browser text ${scale * 100}%, ${seats} seats`;
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  const textSize = (by) => cdp.send("Page.setFontSizes", { fontSizes: { standard: 16 * by, fixed: Math.round(13 * by) } });
  await textSize(scale);
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Jarrod");
    localStorage.setItem("emberisle-water", "simple");
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle);
  // The hotseat deals its own board, a moment later at five or six seats: stage ours only once that one is in.
  await page.evaluate((seats) => window.__emberisle.getState().startHotseat(seats), seats);
  await page.waitForFunction((seats) => window.__emberisle.getState().state?.players.length === seats, seats);
  await page.evaluate(async (seats) => {
    const make = seats > 4 ? (await import("/src/lib/game/expanded.ts")).createExpandedGame : (await import("/src/lib/game/board.ts")).createGame;
    const st = make({ seed: 20261225, humans: [{ name: "Jarrod" }], bots: seats - 1 });
    st.rollOff = null;
    st.phase = "main";
    st.current = st.players[0].id;
    window.__emberisle.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, gameLog: [] });
  }, seats);
  const shows = async (want, label) => {
    // The strip mounts in place of the rail (or back) a frame after the text size changes, then the hole is measured again.
    // A strip that never comes is a failed check below, not a timeout.
    await page.waitForFunction((strip) => !!document.querySelector('[data-testid="seat-strip"]') === strip, want === "strip", { timeout: 15_000 }).catch(() => {});
    await page.locator(".seat-card").nth(Math.min(seats, 4) - 1).waitFor({ state: "attached" });
    await still(page);
    const m = await page.evaluate(() => {
      const hole = window.__isle.insets();
      const shell = document.querySelector("canvas").parentElement;
      const cards = [...document.querySelectorAll(".seat-card")];
      return {
        root: getComputedStyle(document.documentElement).fontSize,
        cards: cards.length,
        widest: Math.max(0, ...cards.map((e) => e.getBoundingClientRect().width)),
        strip: !!document.querySelector('[data-testid="seat-strip"]'),
        shown: cards.filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight; }).length,
        hole,
        fitted: Object.fromEntries(Object.keys(hole).map((k) => [k, parseFloat(shell.style.getPropertyValue(`--hole-${k}`))])),
      };
    });
    // Six cards in a scrolling rail or strip need not all be in view; a classic table's do.
    check(`${name} ${label}: ${want} with ${m.shown} of ${seats} cards in view (root ${m.root})`, m.strip === (want === "strip") && (seats > 4 ? m.shown > 0 : m.shown === seats), m.shown);
    check(`${name} ${label}: a card for every seat`, m.cards === seats, m.cards);
    // A strip cell stays 96 px at any text size, so the online header keeps its room for the countdown and its buttons.
    if (want === "strip") check(`${name} ${label}: strip cells are at most 96 px`, m.widest <= 96.5, m.widest);
    check(`${name} ${label}: the island's room matches it`, (want === "strip") === (m.hole.left === 12) && same(m.hole, m.fitted), { hole: m.hole, fitted: m.fitted });
  };
  await shows(kind, "at load");
  await page.screenshot({ path: `test-results/seat-cards-island-browser-${width}x${height}-${scale * 100}.png` });
  await textSize(1);
  await page.waitForFunction(() => getComputedStyle(document.documentElement).fontSize === "16px");
  await shows(height >= 276 + 54 * seats || seats > 4 ? "rail" : "strip", "back at 100%");
  await textSize(scale);
  await page.waitForFunction((px) => getComputedStyle(document.documentElement).fontSize === px, `${16 * scale}px`);
  await shows(kind, "changed in the open page");
  check(`${name}: no console errors`, errors.length === 0, errors.length ? errors : undefined);
  await context.close();
}

// A window made narrower only (no height or text change) swaps the rail for the strip too, and widening brings the rail back.
for (const [scale, wide, narrow] of [[2, 1600, 1280], [1.5, 1280, 1024], [1.25, 1024, 900]]) {
  const name = `${wide} to ${narrow} wide, browser text ${scale * 100}%`;
  const context = await browser.newContext({ viewport: { width: wide, height: 900 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  const cdp = await context.newCDPSession(page);
  await cdp.send("Page.enable");
  await cdp.send("Page.setFontSizes", { fontSizes: { standard: 16 * scale, fixed: Math.round(13 * scale) } });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.locator(".seat-card").nth(3).waitFor({ state: "attached" });
  for (const [width, strip] of [[wide, false], [narrow, true], [wide, false]]) {
    await page.setViewportSize({ width, height: 900 });
    // A strip or rail that never comes is a failed check below, not a timeout.
    await page.waitForFunction(([w, want]) => innerWidth === w && !!document.querySelector('[data-testid="seat-strip"]') === want, [width, strip], { timeout: 15_000 }).catch(() => {});
    const got = await page.evaluate(() => ({ strip: !!document.querySelector('[data-testid="seat-strip"]'), shown: [...document.querySelectorAll(".seat-card")].filter((e) => e.getBoundingClientRect().width > 0).length }));
    check(`${name}: at ${width} the ${strip ? "strip" : "rail"} shows all four seats`, got.strip === strip && got.shown === 4, got);
  }
  await context.close();
}

await browser.close();
await vite.close();
if (fails.length) {
  console.error(`seat-cards-island-prove: ${fails.length} failed, ${oks} ok`);
  process.exit(1);
}
console.log(`seat-cards-island-prove: ok (${oks} checks)`);
