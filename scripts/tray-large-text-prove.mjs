// #2848: at 150% and 200% text the turn tray on a small upright phone keeps a usable height. Its cap, 100dvh minus 16rem,
// grew with the text and left 56 px of 263 at 320x568. A practice game, your main phase, holding every good, the root size
// set as hand-text-prove does:
// - the hand, Build, Trade and End turn are whole inside the tray's visible box, with no scrolling;
// - the island keeps at least 128 px between the header and the tray;
// - at 100% the cap is what it was, the screen height less 256 px.
// Run: npm run tray-large-text-prove. Screenshots to test-results/tray-large-text-*.png.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SIZES = [
  [320, 568],
  [360, 640],
  [375, 667],
  [390, 844],
  // The iPhone Duo's outer screen upright, with its 44 px side inset.
  [466, 678, { top: 0, right: 44, bottom: 0, left: 0 }],
];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
mkdirSync("test-results", { recursive: true });
const errors = [];
const failures = [];
const check = (ok, message) => { if (!ok) { failures.push(message); console.error(`FAIL ${message}`); } };

try {
  for (const [width, height, insets] of SIZES) {
    for (const scale of [1, 1.5, 2]) {
      const tag = `${width}x${height}@${scale * 100}%`;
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
      await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
      await page.waitForFunction(() => window.__emberisle.getState().state);
      await page.evaluate(async () => {
        const game = window.__emberisle;
        const { createGame } = await import("/src/lib/game/board.ts");
        const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: 3 });
        st.players[0].resources = { timber: 12, clay: 10, wool: 11, grain: 13, ore: 10 };
        st.phase = "main";
        st.rollOff = null;
        st.current = st.players[0].id;
        st.seq++;
        game.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
      });
      await page.getByTestId("hand-dock").waitFor();
      await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'));
      const m = await page.evaluate(() => {
        const stack = document.querySelector("[data-hud-stack]");
        const box = stack.getBoundingClientRect();
        const share = (el) => {
          if (!el) return 0;
          const r = el.getBoundingClientRect();
          return Math.max(0, Math.min(r.bottom, box.bottom, innerHeight) - Math.max(r.top, box.top)) / r.height;
        };
        const end = [...stack.querySelectorAll("button")].find((b) => b.textContent.trim() === "End turn");
        return {
          hand: share(stack.querySelector('[data-testid="hand-dock"]')),
          build: share(stack.querySelector('[data-testid="build-open"]')),
          trade: share(stack.querySelector(".action-utilities > button:nth-of-type(2)")),
          end: share(end),
          island: box.top - document.querySelector(".hud-header").getBoundingClientRect().bottom,
          shown: stack.clientHeight,
          content: stack.scrollHeight,
        };
      });
      console.log(`${tag}: tray ${m.shown}/${m.content}; island ${Math.round(m.island)} px; hand ${m.hand.toFixed(2)}, build ${m.build.toFixed(2)}, trade ${m.trade.toFixed(2)}, end ${m.end.toFixed(2)}`);
      for (const name of ["hand", "build", "trade", "end"]) check(m[name] > 0.99, `${tag}: ${name} is whole (${m[name].toFixed(2)})`);
      check(m.island >= 128, `${tag}: the island keeps 128 px (${Math.round(m.island)})`);
      // Read the cap by giving the tray more rows than any screen holds.
      if (scale === 1) {
        const cap = await page.evaluate(() => {
          const stack = document.querySelector("[data-hud-stack]");
          const tall = stack.appendChild(document.createElement("div"));
          tall.textContent = "more";
          tall.style.cssText = "display:block;height:2000px;flex-shrink:0";
          const h = stack.getBoundingClientRect().height;
          tall.remove();
          return h;
        });
        check(Math.abs(cap - (height - 256)) <= 1, `${tag}: the cap is unchanged at 100% (${cap}, was ${height - 256})`);
      }
      await page.screenshot({ path: `test-results/tray-large-text-${width}x${height}-${scale * 100}.png` });
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log("tray-large-text-prove: PASS");
} finally {
  await browser.close();
  await vite.close();
}
