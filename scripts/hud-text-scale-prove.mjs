// #2171: the table HUD holds up at large text. The root size is set to 100%, 150% and 200% of 16 px, as lobby-text-prove
// does, on five phones with their safe-area insets (SE upright and sideways have none). A practice game against three bots,
// your main phase, holding every good, at these moments: main, your player menu open, the Table menu open, How to play
// open, the Build sheet open and the Game log open. Every time:
// - no visible control sticks out of the screen by more than 1 px, unless a scrolling ancestor clips it;
// - every visible control is at least 44x44 px, the docks' invisible targets included;
// - no visible text is under 11 px;
// - the seat chips do not overlap the Table menu button;
// - zero console errors.
// Run: npm run hud-text-scale-prove. Port from VITE_PORT, default 8477. Screenshots to test-results/hud-text-scale-*.png.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8477;
const STEP_MS = 120_000;
const PHONES = [
  { width: 375, height: 667, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 667, height: 375, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 852, height: 393, insets: { top: 0, right: 59, bottom: 21, left: 59 } },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];
const SCALES = [1, 1.5, 2];
mkdirSync("test-results", { recursive: true });

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${PORT}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

let cases = 0;
let oks = 0;
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (ok) oks++;
  else fails.push(name);
};

// The layout is stable once every control's box is the same over two animation frames in a row.
const stable = (page) =>
  page.waitForFunction(
    () => {
      const sig = [...document.querySelectorAll("button, a[href], input, select, textarea, [role=button], summary")]
        .map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(","); })
        .join("|");
      const w = window.__stableSig;
      window.__stableSig = { sig, n: w && w.sig === sig ? w.n + 1 : 0 };
      return window.__stableSig.n >= 2;
    },
    undefined,
    { timeout: STEP_MS, polling: "raf" },
  );

async function prove(page, tag, moment, errors) {
  await stable(page);
  cases++;
  const m = await page.evaluate(() => {
    const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("data-testid") || el.textContent.trim() || el.tagName).slice(0, 28);
    const shown = (el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest(".sr-only");
    // The box as far as scrolling ancestors let it show. Only a scroller excuses a control: hud-safe-area-prove's walk also
    // trims by overflow: hidden, and the page's own wrapper then trims everything to the screen, so nothing could stick out.
    const scrolls = (v) => v === "auto" || v === "scroll";
    // CSS promotes visible overflow-x to auto beside non-visible overflow-y. Probe the independent x rule,
    // restoring the exact inline style before measuring. Only a real horizontal scroller may trim sideways.
    const xOverflow = new WeakMap();
    const horizontal = (a, x, y) => {
      if (x !== "auto" || y === "visible" || y === "clip") return x;
      if (!xOverflow.has(a)) {
        const inline = a.getAttribute("style");
        const { scrollLeft, scrollTop } = a;
        a.style.setProperty("overflow-y", "visible", "important");
        try { xOverflow.set(a, getComputedStyle(a).overflowX); }
        finally {
          if (inline === null) a.removeAttribute("style"); else a.setAttribute("style", inline);
          a.scrollLeft = scrollLeft; a.scrollTop = scrollTop;
        }
      }
      return xOverflow.get(a);
    };
    const clipped = (el) => {
      const b = el.getBoundingClientRect();
      const r = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(a);
        const c = a.getBoundingClientRect();
        if (scrolls(horizontal(a, overflowX, overflowY))) Object.assign(r, { left: Math.max(r.left, c.left), right: Math.min(r.right, c.right) });
        if (scrolls(overflowY)) Object.assign(r, { top: Math.max(r.top, c.top), bottom: Math.min(r.bottom, c.bottom) });
      }
      return r.right - r.left < 1 || r.bottom - r.top < 1 ? null : r;
    };
    const out = [];
    const small = [];
    let seen = 0;
    for (const el of document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], summary')) {
      if (!shown(el)) continue;
      const b = el.getBoundingClientRect();
      const r = clipped(el);
      if (!r) continue;
      seen++;
      if (b.width < 44 - 0.5 || b.height < 44 - 0.5) small.push(`${label(el)} ${Math.round(b.width)}x${Math.round(b.height)}`);
      if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1)
        out.push(`${label(el)}@${Math.round(r.left)},${Math.round(r.top)}-${Math.round(r.right)},${Math.round(r.bottom)}`);
    }
    const tiny = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      const el = n.parentElement;
      if (!n.textContent.trim() || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || el.closest(".sr-only")) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 11) tiny.push(`${fs}px "${n.textContent.trim().slice(0, 24)}"`);
    }
    const menu = document.querySelector('[aria-label="Table menu"]');
    const mb = menu && shown(menu) ? clipped(menu) : null;
    const chips = [...document.querySelectorAll("[data-menu-trigger]")].filter(shown).map((el) => ({ el, r: clipped(el) })).filter((c) => c.r);
    const hit = mb
      ? chips.filter(({ r }) => r.left < mb.right - 0.5 && r.right > mb.left + 0.5 && r.top < mb.bottom - 0.5 && r.bottom > mb.top + 0.5).map(({ el }) => label(el))
      : [];
    return { seen, out, small, tiny, menu: !!mb, chips: chips.length, hit };
  });
  const name = `${tag} ${moment}`;
  check(`${name}: all ${m.seen} visible controls on the screen`, m.seen > 0 && m.out.length === 0, m.out.length ? m.out : undefined);
  check(`${name}: every visible control is at least 44x44 px`, m.small.length === 0, m.small.length ? m.small : undefined);
  check(`${name}: no visible text under 11 px`, m.tiny.length === 0, m.tiny.length ? m.tiny.slice(0, 8) : undefined);
  check(`${name}: ${m.chips} seat chips clear the Table menu button`, m.menu && m.chips > 0 && m.hit.length === 0, m.menu && !m.hit.length ? undefined : m.hit);
  check(`${name}: no console errors`, errors.length === 0, errors.length ? errors.splice(0) : undefined);
  await page.screenshot({ path: `test-results/hud-text-scale-${tag.replace("@", "-").replace("%", "")}-${moment.replace(/[^a-z0-9]+/gi, "-")}.png` });
}

async function practice(page) {
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.waitForFunction(() => window.__emberisle.getState().state);
  await page.evaluate(async () => {
    const game = window.__emberisle;
    const { createGame } = await import("/src/lib/game/board.ts");
    const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: 3 });
    st.players[0].resources = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
    st.phase = "main";
    st.rollOff = null;
    st.current = st.players[0].id;
    st.seq++;
    game.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
  });
  await page.getByTestId("hand-dock").waitFor({ timeout: STEP_MS });
  await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'), undefined, { timeout: STEP_MS });
}

// Menus and sheets open from a DOM click: whether the opener itself is reachable is what the "main" checks measure.
const press = (locator) => locator.evaluate((el) => el.click());

try {
  for (const { width, height, insets } of PHONES) {
    for (const scale of SCALES) {
      const tag = `${width}x${height}@${scale * 100}%`;
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.setDefaultTimeout(STEP_MS);
      const errors = [];
      page.on("console", (e) => e.type() === "error" && errors.push(e.text()));
      page.on("pageerror", (e) => errors.push(e.message));
      await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
      await page.addInitScript(() => {
        localStorage.setItem("emberisle-name", "Jarrod");
        localStorage.setItem("emberisle-first-game-coach", '"done"');
      });
      await page.goto(url);
      await page.waitForFunction(() => !!window.__emberisle);
      await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
      await practice(page);
      await prove(page, tag, "main", errors);

      const seat = page.locator('[data-menu-trigger="p0"]');
      await press(seat);
      await page.getByTestId("player-menu").waitFor();
      await prove(page, tag, "player menu", errors);
      await press(seat);
      await page.getByTestId("player-menu").waitFor({ state: "detached" });

      const tableMenu = page.getByRole("button", { name: "Table menu" });
      await press(tableMenu);
      await page.getByTestId("table-menu").waitFor();
      await prove(page, tag, "Table menu", errors);

      for (const [moment, item, sheet] of [
        ["How to play", "How to play", page.getByRole("dialog", { name: "How to play" })],
        ["Game log", "Game log", page.getByTestId("game-log")],
      ]) {
        if (!(await page.getByTestId("table-menu").isVisible())) await press(tableMenu);
        await press(page.getByTestId("table-menu").getByRole("button", { name: item }));
        await sheet.waitFor();
        await prove(page, tag, moment, errors);
        await page.keyboard.press("Escape");
        await sheet.waitFor({ state: "detached" });
      }

      if (await page.getByTestId("table-menu").isVisible()) await press(tableMenu);
      await press(page.getByTestId("build-open"));
      await page.getByTestId("build-list").waitFor();
      await prove(page, tag, "Build sheet", errors);
      await context.close();
    }
  }
} finally {
  await browser.close();
  await vite.close();
}

console.log(`hud-text-scale-prove: ${cases} cases, ${oks} ok, ${fails.length} FAIL`);
process.exit(fails.length ? 1 : 0);
