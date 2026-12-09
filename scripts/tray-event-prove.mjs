// #2041 and #2061: the tray's last-event line stays inside the tray when a build is armed. At 390x844 and 320x568 (touch),
// with Outpost and then Upgrade armed on my main turn, the line lies within the tray's edges. At 390x844 (#2061) it also
// stays one line (an ellipsis, not a wrap); at 320x568 (#2041) it may drop to its own line, so the height check is for
// 390 only. Every failure is listed before the run fails. SHOT_DIR=<dir> also writes the four pictures at device scale 2.
// Run: npm run tray-event-prove
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const SHOT_DIR = process.env.SHOT_DIR;
const VIEWS = [
  { width: 320, height: 568 },
  { width: 390, height: 844, oneLine: true },
];
const MODES = ["outpost", "stronghold"];

function game() {
  let g = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 11 });
  while (g.phase !== "roll") g = applyAction(g, g.current, chooseBotAction(g, g.current)).state;
  g.phase = "main";
  g.current = "p0";
  g.dice = [3, 4];
  g.players.find((p) => p.id === "p0").resources = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
  return g;
}

if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const PORT = vite.httpServer.address().port;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const failures = [];
try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: v, hasTouch: true, isMobile: true, deviceScaleFactor: SHOT_DIR ? 2 : 1 });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    const page = await ctx.newPage();
    page.on("pageerror", (e) => failures.push(`${v.width}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
    for (const mode of MODES) {
      await page.evaluate((g) => {
        const e = window.__emberisle;
        if (e.getState().screen !== "play") e.getState().startAi();
        e.setState({ runBots: () => {}, state: g, buildMode: "none", pendingPlace: null, error: null, banner: null, toast: null });
      }, game());
      await page.getByTestId("build-open").waitFor();
      await page.evaluate((mode) => window.__emberisle.setState({ buildMode: mode }), mode);
      await page.getByTestId("build-cancel").waitFor();
      await page.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r)); });
      const m = await page.evaluate(() => {
        const ev = document.querySelector('[data-testid="log-line"]');
        const r = ev.getBoundingClientRect();
        const t = document.querySelector("[data-hud-stack]").getBoundingClientRect();
        return {
          text: ev.textContent.trim(),
          hidden: ev.hidden,
          cut: ev.scrollWidth > ev.clientWidth + 1,
          evRight: r.right,
          trayRight: t.right,
          evLeft: r.left,
          trayLeft: t.left,
          evTop: r.top,
          evBottom: r.bottom,
        };
      });
      const at = `${v.width}x${v.height} ${mode}`;
      console.log(`${at}: event "${m.text}" ${m.evLeft.toFixed(1)}..${m.evRight.toFixed(1)} (${(m.evBottom - m.evTop).toFixed(1)} px), tray ${m.trayLeft.toFixed(1)}..${m.trayRight.toFixed(1)}, cut ${m.cut}`);
      if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${v.width}x${v.height}-${mode}.png` });
      if (!m.text || m.hidden) failures.push(`${at}: no last-event line shown`);
      if (m.evRight > m.trayRight + 0.5 || m.evLeft < m.trayLeft - 0.5) failures.push(`${at}: the last-event line (${m.evLeft.toFixed(1)}..${m.evRight.toFixed(1)}) leaves the tray (${m.trayLeft.toFixed(1)}..${m.trayRight.toFixed(1)})`);
      if (v.oneLine && m.evBottom - m.evTop > 28) failures.push(`${at}: the last-event line wraps (${(m.evBottom - m.evTop).toFixed(1)} px tall)`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await vite.close();
}
for (const f of failures) console.log(`FAIL ${f}`);
if (failures.length) process.exit(1);
console.log("tray-event-prove: the last-event line stays inside the tray at 320x568 and 390x844");
