// #2987: in a short computer window at large text the tray keeps its height and End turn and Roll stay on screen. It stopped
// 13rem under the top, which grows with the text: at 844x390 and 200% only 22 px of it showed and End turn was off the screen.
// A mouse, the browser's own text setting, four seats, in your main phase and before your roll, each with no scrolling:
// - End turn (or Roll) is inside the window and the tray, and on top;
// - the tray cuts nothing off: its content is no taller than its box;
// - the tray stays under the header;
// - at 100% the tray is where it was before the fix.
// #3223: on a bot's turn with one fortune in hand, also at 852x393 and 1024x400: the whole Fortune button is in the tray, on top and
// at least 44 px tall, with no "more below" shade over it, and at 100% it is where it was before that fix.
// Run: npm run short-tray-prove. Port from VITE_PORT, default 8532. Screenshots to test-results/short-tray-*.png.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8532;
const STEP_MS = 120_000;
// The tray's [top, bottom] at 100%, read on main before the fix.
const VIEWS = [
  { width: 844, height: 390, at100: [246, 378] },
  { width: 956, height: 440, at100: [296, 428] },
  { width: 852, height: 393 },
  { width: 1024, height: 400 },
];
// The Fortune button's [top, bottom] at 100% on a bot's turn, read on main before #3223.
const FORTUNE_100 = { 844: [324, 368], 956: [372, 416], 852: [325, 369], 1024: [332, 376] };
const SCALES = [1, 1.5, 2];
mkdirSync("test-results", { recursive: true });

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

let oks = 0;
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (ok) oks++;
  else fails.push(name);
};

for (const { width, height, at100 } of VIEWS) {
  for (const scale of SCALES) {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_MS);
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Page.enable");
    await cdp.send("Page.setFontSizes", { fontSizes: { standard: 16 * scale, fixed: Math.round(13 * scale) } });
    await page.addInitScript(() => {
      localStorage.setItem("emberisle-name", "Jarrod");
      localStorage.setItem("emberisle-water", "simple");
      localStorage.setItem("emberisle-first-game-coach", '"done"');
    });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state?.players.length === 4);
    await page.evaluate(async () => {
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: 3 });
      st.rollOff = null;
      st.phase = "main";
      st.current = st.players[0].id;
      st.dice = [3, 4];
      st.players[0].resources = { timber: 3, clay: 3, wool: 2, grain: 2, ore: 2 };
      window.__emberisle.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, gameLog: [] });
    });
    for (const [phase, label] of at100 ? [["main", "End turn"], ["roll", "Roll"]] : []) {
      const name = `${width}x${height} browser text ${scale * 100}%, ${label}`;
      if (phase === "roll") {
        await page.evaluate(() => {
          const g = window.__emberisle;
          g.setState({ state: { ...g.getState().state, phase: "roll", dice: null } });
        });
      }
      const button = page.locator("[data-hud-stack]").getByRole("button", { name: label, exact: true });
      // It may be off the screen, so wait for it to be in the page, not in view.
      await button.waitFor({ state: "attached" });
      // Still for three frames: the header and the seats' strip settle a moment after the text size is read.
      await page.waitForFunction(
        (phase) => {
          const t = document.querySelector("[data-hud-stack]");
          if (t.dataset.phase !== phase) return false;
          const r = t.getBoundingClientRect();
          const sig = JSON.stringify([r.top, r.bottom, t.scrollHeight, document.querySelector(".hud-header").getBoundingClientRect().bottom]);
          const was = window.__still;
          window.__still = { sig, n: was?.sig === sig ? was.n + 1 : 0 };
          return window.__still.n >= 3;
        },
        phase,
        { polling: "raf" },
      );
      const m = await button.evaluate((el) => {
        const t = document.querySelector("[data-hud-stack]");
        const r = t.getBoundingClientRect();
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
        return {
          tray: [Math.round(r.top), Math.round(r.bottom)],
          button: [Math.round(b.top), Math.round(b.bottom)],
          inside: b.top >= r.top && b.bottom <= r.bottom && b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight,
          onTop: !!hit && el.contains(hit),
          content: t.scrollHeight,
          room: t.clientHeight,
          header: Math.round(document.querySelector(".hud-header").getBoundingClientRect().bottom),
        };
      });
      check(`${name}: on screen with no scrolling`, m.inside && m.onTop, { button: m.button, tray: m.tray });
      check(`${name}: the tray cuts nothing off`, m.content <= m.room + 1, { content: m.content, room: m.room });
      check(`${name}: the tray is under the header`, m.tray[0] >= m.header, { tray: m.tray, header: m.header });
      if (scale === 1 && phase === "main") check(`${name}: the tray is where it was`, m.tray[0] === at100[0] && m.tray[1] === at100[1], m.tray);
      await page.screenshot({ path: `test-results/short-tray-${width}x${height}-${scale * 100}-${phase}.png` });
    }
    {
      const name = `${width}x${height} browser text ${scale * 100}%, a bot's turn, Fortune`;
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.phase = "main";
        st.dice = [3, 4];
        st.current = st.players[1].id;
        st.players[0].hidden.knight = 1;
        g.setState({ runBots: () => {}, state: st });
      });
      const button = page.getByTestId("fortunes-button");
      await page.waitForFunction(() => document.querySelector(".tray-extra > [data-testid='fortunes-button']"));
      await page.evaluate(() => { window.__still = null; });
      await page.waitForFunction(
        () => {
          const r = document.querySelector("[data-hud-stack]").getBoundingClientRect(), b = document.querySelector("[data-testid='fortunes-button']").getBoundingClientRect();
          const sig = JSON.stringify([r.top, r.bottom, b.top, b.bottom, !!document.querySelector("[data-testid='hud-more-below']")]);
          const was = window.__still;
          window.__still = { sig, n: was?.sig === sig ? was.n + 1 : 0 };
          return window.__still.n >= 3;
        },
        null,
        { polling: "raf" },
      );
      const m = await button.evaluate((el) => {
        const r = document.querySelector("[data-hud-stack]").getBoundingClientRect(), b = el.getBoundingClientRect();
        const hit = document.elementFromPoint((b.left + b.right) / 2, b.bottom - 3);
        return { tray: [Math.round(r.top), Math.round(r.bottom)], button: [Math.round(b.top), Math.round(b.bottom)], inside: b.top >= r.top && b.bottom <= r.bottom, onTop: !!hit && el.contains(hit), shade: !!document.querySelector("[data-testid='hud-more-below']") };
      });
      check(`${name}: whole in the tray, at least 44 px tall`, m.inside && m.onTop && m.button[1] - m.button[0] >= 44, m);
      check(`${name}: no "more below" shade over it`, !m.shade);
      if (scale === 1) check(`${name}: where it was`, m.button[0] === FORTUNE_100[width][0] && m.button[1] === FORTUNE_100[width][1], m.button);
      await page.screenshot({ path: `test-results/short-tray-${width}x${height}-${scale * 100}-fortune.png` });
    }
    check(`${width}x${height} ${scale * 100}%: no console errors`, errors.length === 0, errors.length ? errors : undefined);
    await context.close();
  }
}

await browser.close();
await vite.close();
if (fails.length) {
  console.error(`short-tray-prove: ${fails.length} failed, ${oks} ok`);
  process.exit(1);
}
console.log(`short-tray-prove: ok (${oks} checks)`);
