// #3163: on an upright phone the tray's newest-event line is readable or not there, never a stub like "B…". A practice game at
// 390x844, 440x956, 320x568, 360x740 and 466x678, at your first placement, another seat's, and in the roll-off:
// - words that show have 144 px or are whole; with less room nothing at all is drawn there, not even the ellipsis;
// - hiding them moves nothing: the instruction and the tray are where they are with the words forced to show;
// - on your roll, with room again, the line shows, and at 320x568 it keeps its own row under the instruction.
// Run: npm run event-line-prove [-- <folder for screenshots>].
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/event-line";
mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let failed = 0;
const check = (what, ok, saw) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || saw === undefined ? "" : ` ${JSON.stringify(saw)}`}`);
};
const FLOOR = 144;
const NEWS = "Bot built an outpost for Pine.";
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const read = (page) => page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 2) / 2); };
  const line = document.querySelector('[data-testid="log-line"]');
  const words = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode()?.parentElement ?? line;
  return {
    words: line.textContent, shows: getComputedStyle(words).visibility === "visible" && line.getClientRects().length > 0,
    room: line.clientWidth, needs: Math.max(line.scrollWidth, words.scrollWidth), line: box(line),
    tray: box(document.querySelector("[data-hud-stack]")), instruction: box(document.querySelector('[data-testid="turn-banner"]')),
  };
});

async function run(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => check(`${width}x${height}: no page error`, false, e.message));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Jarrod");
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state && document.querySelector("[data-hud-stack]"));
  for (const step of ["first placement", "another seat's placement", "roll-off, another seat", "your roll"]) {
    const tag = `${width}x${height} ${step}`;
    const phase = step.startsWith("roll-off") ? "rollOff" : step === "your roll" ? "roll" : "setupSettle";
    await page.evaluate(([step, phase, news]) => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      // Nobody plays by themselves here: a bot's turn would move the game on between two readings.
      for (const p of st.players) p.kind = "human";
      const me = st.players.find((p) => p.id === g.getState().localId);
      st.current = step.includes("another") ? st.players.find((p) => p !== me).id : me.id;
      st.phase = phase;
      st.rollOff = phase === "rollOff" ? { rolls: {}, pending: st.players.map((p) => p.id) } : null;
      st.seq += 100;
      g.setState({ state: st, banner: null, error: null, buildMode: "none", pendingPlace: null, gameLog: [{ text: news, at: Date.now() }] });
    }, [step, phase, NEWS]);
    await page.waitForFunction((phase) => document.querySelector("[data-hud-stack]")?.dataset.phase === phase, phase);
    await page.waitForFunction(() => !document.querySelector("[data-rising]"));
    await frames(page);
    const now = await read(page);
    await page.screenshot({ path: path.join(SHOTS, `${width}x${height}-${step.replace(/[^a-z]+/g, "-")}.png`) });
    check(`${tag}: the line still holds the news`, now.words === NEWS, now);
    check(`${tag}: the words are readable or absent`, !now.shows || now.room >= FLOOR || now.needs <= now.room, now);
    if (step === "your roll" || width === 320) check(`${tag}: there is room, so they show`, now.shows, now);
    if (!now.shows) {
      // Nothing is drawn where the line is: the same pixels as with the whole line hidden.
      const [left, top, right, bottom] = now.line;
      const clip = { x: Math.floor(left), y: Math.floor(top), width: Math.max(1, Math.min(width, Math.ceil(right)) - Math.floor(left)), height: Math.ceil(bottom) - Math.floor(top) };
      const ink = await page.screenshot({ clip });
      const style = await page.addStyleTag({ content: '[data-testid="log-line"] { visibility: hidden !important; }' });
      await frames(page);
      const none = await page.screenshot({ clip });
      check(`${tag}: no ellipsis is left behind`, ink.equals(none), clip);
      await style.evaluate((el) => { el.textContent = '[data-testid="log-line"], [data-testid="log-line"] * { visibility: visible !important; }'; });
      await frames(page);
      const forced = await read(page);
      check(`${tag}: hiding them moves nothing`, forced.shows && JSON.stringify([forced.tray, forced.instruction]) === JSON.stringify([now.tray, now.instruction]), { now, forced });
      await style.evaluate((el) => el.remove());
    }
  }
  await context.close();
}

try {
  await Promise.all([run(390, 844), run(440, 956), run(320, 568)]);
  await Promise.all([run(360, 740), run(466, 678)]);
} catch (e) {
  check("the proof ran to its end", false, String(e));
} finally {
  await browser.close();
  await vite.close();
}
console.log(failed ? `event-line-prove: ${failed} FAILED` : "event-line-prove: ok");
process.exit(failed ? 1 : 0);
