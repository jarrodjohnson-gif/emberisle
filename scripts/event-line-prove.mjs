// #3163: on an upright phone, before the first roll, the tray's newest-event line is whole or not seen, never a stub like "B…". A
// practice game at 390x844, 440x956, 320x568, 360x740 and 466x678, at your first placement, another seat's, and in the roll-off:
// - the line is seen whole, or nothing at all is drawn there, not even an ellipsis (320x568: a row of its own, 144 px or more);
// - it moves nothing: the instruction and the tray are where they are for one short word, which is seen wherever it fits;
// - on your roll the line shows as it did.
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
const LONG = "The isle is dealt. Roll for first place.";
const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
const news = async (page, text) => {
  await page.evaluate((text) => window.__emberisle.setState({ gameLog: [{ text, at: Date.now() }] }), text);
  await frames(page);
};

// `seen` is what of the line's box its own room lets through; `whole` is all of it, with no ellipsis.
const read = (page) => page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 2) / 2); };
  const line = document.querySelector('[data-testid="log-line"]');
  const room = box(line.parentElement);
  const at = box(line);
  const seen = line.checkVisibility({ visibilityProperty: true }) && at[2] > at[0] && at[1] < room[3] && at[3] > room[1];
  return {
    words: line.textContent, seen, whole: seen && line.scrollWidth <= line.clientWidth && at[0] >= room[0] - 0.5 && at[2] <= room[2] + 0.5 && at[1] >= room[1] - 0.5 && at[3] <= room[3] + 0.5,
    width: line.clientWidth, needs: line.scrollWidth, room,
    places: JSON.stringify([box(document.querySelector("[data-hud-stack]")), box(document.querySelector('[data-testid="turn-banner"]'))]),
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
    await page.screenshot({ path: path.join(SHOTS, `${width}x${height}-${step.replace(/[^a-z]+/g, "-")}.png`) });
    if (step === "your roll") {
      const now = await read(page);
      check(`${tag}: the line shows`, now.words === NEWS && now.seen && now.width >= FLOOR, now);
      continue;
    }
    await news(page, "Go.");
    const short = await read(page);
    for (const text of [NEWS, LONG]) {
      await news(page, text);
      const now = await read(page);
      check(`${tag}, "${text}": the line still holds the news`, now.words === text, now);
      if (width === 320) check(`${tag}, "${text}": the line has its own row, 144 px or more`, now.seen && now.width >= FLOOR, now);
      else check(`${tag}, "${text}": the line is whole or not seen`, now.whole || !now.seen, now);
      check(`${tag}, "${text}": nothing moves for it`, now.places === short.places, { now, short });
      if (now.seen) continue;
      // Nothing is drawn beside the instruction: the same pixels as with the line gone.
      const [left, top, right, bottom] = now.room;
      const clip = { x: Math.floor(left), y: Math.floor(top), width: Math.max(1, Math.min(width, Math.ceil(right)) - Math.floor(left)), height: Math.ceil(bottom) - Math.floor(top) };
      const ink = await page.screenshot({ clip });
      const style = await page.addStyleTag({ content: '[data-testid="log-line"] { visibility: hidden !important; }' });
      await frames(page);
      check(`${tag}, "${text}": nothing is drawn there`, ink.equals(await page.screenshot({ clip })), clip);
      await style.evaluate((el) => el.remove());
    }
    // It is the words' length that hides them, not the step: a line that fits is seen.
    if (width >= 440) check(`${tag}: a line that fits is seen whole`, short.whole, short);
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
