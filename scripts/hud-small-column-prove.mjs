// #2910: on the smallest sideways phone (568x320) at 100% text, Build, Trade, a held fortune and End turn were not all in view:
// the first three sat half under the pinned End turn row. A practice game in your main phase, holding a fortune, at four and
// six seats, with and without goods: each of the four is whole with no scrolling, 44 px or more both ways, clear of the others,
// and a real tap 3 px above its bottom edge lands on it. The "more below" shade does not reach them.
// Run: npm run hud-small-column-prove [-- <folder for screenshots>].
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/hud-small-column";
mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const failures = [];

try {
  for (const players of [4, 6]) {
    for (const goods of [true, false]) {
      const tag = `568x320 ${players} seats, ${goods ? "with" : "no"} goods`;
      const context = await browser.newContext({ viewport: { width: 568, height: 320 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
      await page.addInitScript(() => {
        localStorage.setItem("emberisle-name", "Jarrod");
        localStorage.setItem("emberisle-first-game-coach", '"done"');
      });
      await page.goto(url);
      await page.waitForFunction(() => !!window.__emberisle);
      await page.evaluate((n) => window.__emberisle.getState().startHotseat(n), players);
      await page.waitForFunction(() => window.__emberisle.getState().state);
      await page.evaluate(async ([players, goods]) => {
        const { createGame } = await import("/src/lib/game/board.ts");
        const st = createGame({ seed: 20261223, humans: [{ name: "Jarrod" }], bots: players - 1 });
        const me = st.players[0];
        me.resources = goods ? { timber: 12, clay: 10, wool: 11, grain: 13, ore: 10 } : { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
        me.hidden[Object.keys(me.hidden)[0]] = 1;
        for (const v of st.vertices.filter((v) => v.hexes.length === 3).slice(0, 2)) v.building = { playerId: me.id, kind: "outpost" };
        st.phase = "main";
        st.dice = [3, 5];
        st.rollOff = null;
        st.current = me.id;
        st.seq++;
        window.__emberisle.setState({ offer: null, declined: [], state: st, localId: me.id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
      }, [players, goods]);
      await page.getByTestId("fortunes-button").waitFor();
      // The +N tabs over the cards leave after 3 s.
      await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      // Taps are recorded and stopped before React hears them, so none of them ends the turn or opens a sheet.
      await page.evaluate(() => {
        window.__taps = [];
        window.addEventListener("click", (e) => { window.__taps.push(e.target.closest("button")?.textContent.trim()); e.stopPropagation(); e.preventDefault(); }, true);
      });
      const boxes = await page.evaluate(() => {
        const stack = document.querySelector("[data-hud-stack]");
        const all = [...stack.querySelectorAll("button")];
        const shade = document.querySelector('[data-testid="hud-more-below"]')?.getBoundingClientRect();
        return ["Build", "Trade", "Fortune · 1", "End turn"].map((name) => {
          const b = all.find((el) => el.textContent.trim() === name);
          if (!b) return { name };
          const r = b.getBoundingClientRect();
          // The 3 px shade may touch a button's last 4 px, never more.
          const under = !!shade && shade.top < r.bottom - 4.5 && shade.bottom > r.top + 0.5;
          return { name, under, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        });
      });
      for (const [i, b] of boxes.entries()) {
        if (b.width === undefined) { failures.push(`${tag}: no ${b.name} button`); continue; }
        const says = JSON.stringify(b);
        if (!(b.width >= 44 && b.height >= 44)) failures.push(`${tag}: ${b.name} is 44 px or more both ways ${says}`);
        if (!(b.left >= 0 && b.right <= 568 && b.top >= 0 && b.bottom <= 320)) failures.push(`${tag}: ${b.name} is on the screen ${says}`);
        if (b.under) failures.push(`${tag}: the "more below" shade is off ${b.name} ${says}`);
        for (const o of boxes.slice(i + 1)) {
          if (o.width !== undefined && b.left < o.right - 0.5 && o.left < b.right - 0.5 && b.top < o.bottom - 0.5 && o.top < b.bottom - 0.5) failures.push(`${tag}: ${b.name} and ${o.name} do not overlap ${says} ${JSON.stringify(o)}`);
        }
        await page.evaluate(() => { window.__taps.length = 0; });
        await page.touchscreen.tap((b.left + b.right) / 2, b.bottom - 3);
        const taps = await page.evaluate(() => window.__taps);
        if (taps[0] !== b.name) failures.push(`${tag}: a tap near the bottom of ${b.name} lands on it, not ${JSON.stringify(taps)}`);
      }
      console.log(`${tag}: ${boxes.map((b) => `${b.name} ${Math.round(b.top)}-${Math.round(b.bottom)}`).join(", ")}`);
      await page.screenshot({ path: path.join(SHOTS, `568x320-${players}-${goods ? "goods" : "empty"}.png`) });
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(failures, []);
  console.log("hud-small-column-prove: PASS");
} finally {
  await browser.close();
  await vite.close();
}
