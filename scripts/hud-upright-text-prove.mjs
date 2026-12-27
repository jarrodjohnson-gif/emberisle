// #2866: upright, at large text, a held fortune pushed End turn off the tray, at 320x568 and 200% off the screen.
// Your turn in a practice game holding 0 or 1 fortunes, the root size set as hud-column-text-prove does:
// - Build, Trade, Fortune and End turn are whole inside the tray and the screen, on top and at least 44 px;
// - no two of them overlap, and each one's words stay inside it;
// - Roll and Fortune before the roll are too;
// - at every text size they sit where they sit at 100%.
// At 320x568 with a fortune, the CI runner's font (DejaVu Sans) is too wide for the four words side by side at any text size,
// 100% included (so before this change too). There the words are not checked, and the log says so.
// Run: npm run hud-upright-text-prove [-- <folder for screenshots>].
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/hud-upright-text";
mkdirSync(SHOTS, { recursive: true });
const SIZES = [
  { width: 320, height: 568 },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { width: 440, height: 956, insets: { top: 62, right: 0, bottom: 34, left: 0 } },
  // The iPhone Duo upright.
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
];
const STATES = [["main", 0], ["main", 1], ["roll", 0], ["roll", 1]];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };

// Runs in the page.
const measure = () => {
  const stack = document.querySelector("[data-hud-stack]");
  const box = stack.getBoundingClientRect();
  const row = stack.querySelector(".action-utilities") ?? stack.querySelector(".hud-roll");
  let need = -8; // the words side by side, with the row's 8 px gaps
  const buttons = [...row.querySelectorAll("button")].map((b) => {
    const r = b.getBoundingClientRect();
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    const range = document.createRange();
    range.selectNodeContents(b);
    // The ready mark sits on the corner and the read-outs are clipped, so only the words and icons count.
    const inside = [...b.childNodes].filter((n) => !(n instanceof Element && (n.matches(".build-ready-mark, .sr-only") || !n.getBoundingClientRect().width)));
    const words = inside.map((n) => (range.selectNode(n), range.getBoundingClientRect())).filter((t) => t.width > 0);
    const spill = words.some((t) => t.left < r.left - 0.5 || t.right > r.right + 0.5);
    need += 8 + Math.max(...words.map((t) => t.right)) - Math.min(...words.map((t) => t.left));
    const mark = b.querySelector(".build-ready-mark")?.getBoundingClientRect();
    const word = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    let marked = false;
    if (mark && word) {
      range.selectNodeContents(word);
      const t = range.getBoundingClientRect();
      marked = mark.left < t.right - 1 && mark.bottom > t.top + 4;
    }
    return {
      name: b.textContent.trim(), spill, marked,
      whole: r.left >= box.left - 0.5 && r.right <= Math.min(box.right, innerWidth) + 0.5 && r.top >= box.top - 0.5 && r.bottom <= Math.min(box.bottom, innerHeight) + 0.5,
      top: !!hit && (b === hit || b.contains(hit)),
      at: [r.left, r.top, r.right, r.bottom].map(Math.round),
    };
  });
  return { buttons, fits: need <= row.getBoundingClientRect().width };
};

const run = async ({ width, height, insets }) => {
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
  for (const [phase, held] of STATES) {
    await page.evaluate(async ([phase, held]) => {
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: 3 });
      const me = st.players[0];
      me.resources = { timber: 12, clay: 10, wool: 11, grain: 13, ore: 10 };
      if (held) me.hidden.plenty = held;
      st.phase = phase;
      if (phase === "main") st.dice = [3, 5];
      st.rollOff = null;
      st.current = me.id;
      st.seq++;
      window.__emberisle.setState({ offer: null, declined: [], state: st, localId: me.id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
    }, [phase, held]);
    await page.locator(`[data-hud-stack] ${phase === "main" ? ".action-utilities" : ".hud-roll"}`).waitFor();
    await page.getByTestId("fortunes-button").waitFor({ state: held ? "visible" : "detached" });
    let at100;
    for (const scale of [1, 1.25, 1.5, 2]) {
      const tag = `${width}x${height} ${scale * 100}% ${phase}, ${held} fortunes`;
      await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * scale);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const { buttons, fits } = await page.evaluate(measure);
      console.log(`${tag}: ${buttons.map((b) => `${b.name} ${b.at[0]}-${b.at[2]}`).join(", ")}`);
      const wants = (phase === "main" ? 3 : 1) + held;
      check(fits || width === 320, `${tag}: the words fit side by side`);
      check(fits || (width === 320 && phase === "main" && held > 0), `${tag}: only the four buttons at 320 px may be too wide for a font`);
      if (!fits) console.log(`  the words are wider than the row in this font: not checked`);
      check(buttons.length === wants, `${tag}: found ${buttons.length} buttons, wants ${wants}`);
      for (const [i, b] of buttons.entries()) {
        const says = JSON.stringify(b);
        check(b.whole && b.top, `${tag}: ${b.name} is whole and on top ${says}`);
        check(b.at[2] - b.at[0] >= 44 && b.at[3] - b.at[1] >= 44, `${tag}: ${b.name} is at least 44 px ${says}`);
        check(!fits || !b.spill, `${tag}: ${b.name} runs out of its button ${says}`);
        check(!b.marked, `${tag}: the ready mark covers ${b.name} ${says}`);
        for (const o of buttons.slice(i + 1)) check(b.at[2] <= o.at[0] || o.at[2] <= b.at[0] || b.at[3] <= o.at[1] || o.at[3] <= b.at[1], `${tag}: ${b.name} overlaps ${o.name}`);
      }
      const places = buttons.map((b) => [b.at[0], b.at[2], b.at[3] - b.at[1]]);
      at100 ??= places;
      check(JSON.stringify(places) === JSON.stringify(at100), `${tag}: the buttons sit where they do at 100% ${JSON.stringify(places)} ${JSON.stringify(at100)}`);
      await page.screenshot({ path: path.join(SHOTS, `${width}x${height}-${phase}-${held}-${scale * 100}.png`) });
    }
  }
  await context.close();
};

try {
  for (let i = 0; i < SIZES.length; i += 2) await Promise.all(SIZES.slice(i, i + 2).map(run));
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log("hud-upright-text-prove: PASS");
} finally {
  await browser.close();
  await vite.close();
}
