// #3161: while the floating banner says who places first, the tray's newest-event line does not say it again.
// A real practice game from "Play with bots", at 768x1024 and 844x390 on touch, 1280x720 with a mouse and 390x844 on touch.
// You are the last to roll in the roll-off, against bots that rolled lower, so your own Roll press makes you place first:
// - with the banner up, "Jarrod places first, then ..." is on screen once, in the banner, at 100% and 200% text (390x844: 100%);
// - with the banner gone, the tray's line says it, once; the tray, its status and that line keep their places through both;
// - a banner with other words leaves the tray's line on screen.
// Zero console errors. Saves test-results/setup-sentence-<size>-<moment>.png. Run: npm run setup-sentence-prove
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const VIEWS = [
  { width: 768, height: 1024, touch: true },
  { width: 1280, height: 720, touch: false },
  { width: 844, height: 390, touch: true },
  // At 200% text the tray's line has no width here, with or without a banner (#3163), so only 100% is read.
  { width: 390, height: 844, touch: true, texts: [100] },
];
mkdirSync("test-results", { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const fails = [];
let oks = 0;
const check = (name, fn) => {
  try {
    fn();
    oks++;
    console.log(`ok   ${name}`);
  } catch (e) {
    fails.push(name);
    console.log(`FAIL ${name}: ${e.message}`);
  }
};

// Where the sentence is drawn: every element whose own text has it, on screen and not kept for a screen reader.
const read = (page, sentence) =>
  page.evaluate((sentence) => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom].map(Math.round);
    };
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("");
    return {
      said: [...document.body.querySelectorAll("*")]
        .filter((el) => own(el).includes(sentence) && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 1)
        .map((el) => el.dataset.testid ?? el.tagName),
      line: document.querySelector('[data-testid="log-line"]').checkVisibility({ visibilityProperty: true }),
      places: { tray: box("[data-hud-stack]"), status: box('[data-testid="turn-banner"]'), line: box('[data-testid="log-line"]') },
    };
  }, sentence);

// The banner's text (null: no banner) is drawn, its fade has ended and five frames in a row agree on the tray.
const still = async (page, banner) => {
  await page.evaluate(() => { window.__traySig = null; });
  await page.waitForFunction((banner) => {
    if ((document.querySelector('[data-testid="banner"]')?.textContent ?? null) !== banner) return false;
    if (document.querySelector('[data-testid="banner"]')?.getAnimations().some((a) => a.playState === "running")) return false;
    const sig = [...document.querySelectorAll('[data-hud-stack], [data-hud-stack] *, [data-testid="banner"]')]
      .map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join(); }).join("|");
    const was = window.__traySig;
    window.__traySig = { sig, n: was?.sig === sig ? was.n + 1 : 0 };
    return window.__traySig.n >= 5;
  }, banner, { timeout: STEP_MS, polling: "raf" });
};
const show = async (page, banner) => {
  await page.evaluate((banner) => window.__emberisle.setState({ banner }), banner);
  await still(page, banner);
};

const view = async ({ width, height, touch, texts = [100, 200] }) => {
  const tag = `${width}x${height}`;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Jarrod");
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state?.phase === "rollOff");
  await page.evaluate(() => {
    const game = window.__emberisle;
    const { localId } = game.getState();
    const st = structuredClone(game.getState().state);
    st.rollOff = { rolls: Object.fromEntries(st.players.filter((p) => p.id !== localId).map((p) => [p.id, 0])), pending: [localId] };
    st.current = localId;
    st.seq++;
    window.__banners = [];
    game.subscribe((s) => { if (s.banner && s.banner !== window.__banners.at(-1)) window.__banners.push(s.banner); });
    game.setState({ state: st, banner: null });
  });
  await page.getByRole("button", { name: "Roll", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state.phase === "setupSettle");
  const { sentence, banner, mine } = await page.evaluate(() => {
    const s = window.__emberisle.getState();
    return { sentence: s.gameLog.at(-1).text, banner: window.__banners.at(-1), mine: s.state.current === s.localId };
  });
  check(`${tag}: your first placement, and the game's own banner says who places first`, () => {
    assert.ok(mine);
    assert.match(sentence, /^Jarrod places first, then .+\.$/);
    assert.ok(banner?.includes(sentence), JSON.stringify({ banner, sentence }));
  });
  // The game takes its banner down after 2.5 s. The same words are put back below, with no timer, so they hold while measured.
  await page.waitForFunction(() => window.__emberisle.getState().banner === null);
  for (const percent of texts) {
    const at = `${tag} ${percent}%`;
    await page.evaluate((percent) => { document.documentElement.style.fontSize = `${percent}%`; }, percent);
    await still(page, null);
    const after = await read(page, sentence);
    check(`${at}: with no banner the tray's line says it, once`, () => assert.deepEqual(after.said, ["log-line"]));
    await show(page, banner);
    const during = await read(page, sentence);
    await page.screenshot({ path: `test-results/setup-sentence-${tag}-${percent}.png` });
    check(`${at}: with the banner up the sentence is on screen once, in the banner`, () => assert.deepEqual(during.said, ["banner"]));
    check(`${at}: the tray, its status and its line keep their places`, () => assert.deepEqual(during.places, after.places));
    await show(page, "Dune holds the longest path");
    const other = await read(page, sentence);
    check(`${at}: a banner with other words leaves the tray's line`, () => assert.ok(other.line && other.said.join() === "log-line", JSON.stringify(other)));
    await show(page, null);
  }
  await context.close();
};

try {
  for (const v of VIEWS) await view(v);
  check("no console errors", () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
  await vite.close();
}
console.log(`setup-sentence-prove: ${oks} ok, ${fails.length} FAIL`);
process.exit(fails.length ? 1 : 0);
