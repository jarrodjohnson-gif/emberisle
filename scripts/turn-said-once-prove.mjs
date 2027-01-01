// #3226: on your roll the "Your turn" stamp and the tray's status say whose turn it is, so the tray's newest-event line does not say
// it again. A first practice game with the tips on, at 390x844, 1280x720 and 844x390, the setup played through the store and the bots
// playing for real, until your first roll:
// - with the stamp up, the line says neither "Jarrod's turn." nor anything cut from it, and keeps the rest of its news;
// - with no other news the line is quiet, and the tray stands where it stands with news;
// - with your dice in the air (#3234) it still does not say it;
// - on another seat's roll the line still says whose turn it is.
// Run: npm run turn-said-once-prove [-- <folder for screenshots>].
import { mkdirSync } from "node:fs";
import path from "node:path";
import { pauseHealthClock } from "./health-clock.mjs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/turn-said-once";
mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: !!process.argv[2], args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let failed = 0;
const check = (what, ok, saw) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || saw === undefined ? "" : ` ${JSON.stringify(saw)}`}`);
};
const TURN = "Jarrod's turn.";
const STILL_MS = 60_000;
const STAMP_BY_MS = 90_000;
// The page's clock is held (below), so two frames are 34 ms of it.
const frames = (page) => page.clock.runFor(34);

// What the line says to the eye: "" when it is hidden.
const read = (page) => page.evaluate(() => {
  const line = document.querySelector('[data-testid="log-line"]');
  const g = window.__emberisle.getState();
  const tray = document.querySelector("[data-hud-stack]").getBoundingClientRect();
  return {
    says: line.checkVisibility({ visibilityProperty: true }) ? line.textContent : "", last: g.gameLog.at(-1)?.text,
    stamp: !!document.querySelector('[data-testid="turn-moment"]'), tip: document.querySelector('[data-testid="first-game-coach"]')?.dataset.step,
    status: document.querySelector('[data-testid="turn-banner"]').textContent, tray: [tray.top, tray.bottom].map(Math.round), phase: g.state.phase,
  };
});

async function run(width, height, touch) {
  const tag = `${width}x${height}`;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.on("pageerror", (e) => check(`${tag}: no page error`, false, e.message));
  await page.addInitScript(() => localStorage.setItem("emberisle-name", "Jarrod"));
  await page.clock.install();
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state);
  // From here the page's clock only moves when this proof moves it, so no wait depends on how fast the machine is, and the stamp,
  // which leaves by itself after 8 s, is still up for every read below.
  await pauseHealthClock(page);
  // My roll-off die and my four setup picks go through the store; the bots take their own turns. My outposts wait for the
  // first-game tip: it is in the stamp's chunk, and a stamp that loads as late as your roll takes that roll for old news and never shows.
  const play = () => page.evaluate(() => {
    const g = window.__emberisle.getState();
    const s = g.state;
    const tip = !!document.querySelector('[data-testid="first-game-coach"]');
    const mine = s.current === g.localId;
    if (mine) {
      if (s.phase === "rollOff") g.dispatch({ type: "roll" });
      else if (s.phase === "setupSettle" && tip) g.dispatch({ type: "setupSettle", vertexId: g.highlights().vertices[0] });
      else if (s.phase === "setupRoad") g.dispatch({ type: "setupRoad", edgeId: g.highlights().edges[0] });
    }
    return { loading: mine && s.phase === "setupSettle" && !tip, up: s.phase === "roll" && mine && !!document.querySelector('[data-testid="turn-moment"]'), at: `${s.phase} ${s.current} turn ${s.turn} move ${s.seq}` };
  });
  // The stamp has STAMP_BY_MS of the page's own time to come, which a slow machine does not use up. The wait for the chunk is real
  // time, so it is not counted there: it ends when the game has stood still for STILL_MS.
  let moved = Date.now(), last = "", played = 0;
  for (;;) {
    const { up, at, loading } = await play();
    if (up) break;
    if (at !== last) [moved, last] = [Date.now(), at];
    if (Date.now() - moved > STILL_MS) throw new Error(`${tag}: the game stands still before your first "Your turn" stamp (${at})`);
    if (played >= STAMP_BY_MS) throw new Error(`${tag}: no first "Your turn" stamp in ${STAMP_BY_MS / 1000} s of the page's time (${at})`);
    if (!loading) played += 100;
    await page.clock.fastForward(100);
  }
  await page.clock.fastForward(5000); // it stays up: it leaves after 8 s
  // The seat that places first rolls first and its log ends with a placement, not a turn, so the turn comes round here by the log
  // line a bot's pass writes. The stamp is the page's own, from the real first roll.
  const say = async (text) => {
    await page.evaluate((text) => { const g = window.__emberisle; g.setState({ banner: null, gameLog: [...g.getState().gameLog, { text, at: Date.now() }] }); }, text);
    await frames(page);
  };
  await say(`Bot passed for Pine; ${TURN}`);
  const first = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-passed.png`) });
  // Sideways the tip stands in the line's own place under the title (#3342), so there the line is read once Skip has put the tip away.
  const stands = await page.evaluate(() => !!document.querySelector('.tray-top > [data-testid="first-game-coach"]'));
  check(`${tag}: ${width === 844 ? "the tip stands in the line's place" : "the tip and the line both show"}`, stands === (width === 844) && (first.says === "") === stands, { stands, first });
  if (stands) {
    // Not a press on the page: that would send the stamp away with it.
    await page.getByRole("button", { name: "Skip tips" }).evaluate((el) => el.click());
    await frames(page);
  }
  const passed = { ...(await read(page)), tip: first.tip };
  check(`${tag}: the tray stays where it is with or without the tip`, passed.tray.join() === first.tray.join(), { first, passed });
  check(`${tag}: the stamp and the tip are up on your first roll`, passed.stamp && passed.tip === "2" && passed.phase === "roll" && passed.last.endsWith(TURN), passed);
  check(`${tag}: the line does not say it is your turn`, !/turn/.test(passed.says), passed);
  check(`${tag}: the line keeps the rest of its news`, passed.says === "Bot passed for Pine.", passed);
  const stamps = await page.getByTestId("turn-moment").count();
  check(`${tag}: one stamp says it`, stamps === 1, stamps);

  await say(TURN);
  const alone = await read(page);
  check(`${tag}: with no other news the line is quiet`, alone.stamp && alone.says === "", alone);
  check(`${tag}: a quiet line leaves the tray where it is`, alone.tray.join() === passed.tray.join(), { alone, passed });

  // Your own roll: the line keeps what it said before the roll until the dice land (#3234), so your turn is not said then either.
  await say(`Bot passed for Pine; ${TURN}`);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const mine = await page.evaluateHandle(() => window.__emberisle.getState().state);
  await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
  await frames(page);
  const air = await read(page);
  check(`${tag}: with your dice in the air the line still does not say it is your turn`, air.phase !== "roll" && air.says === "Bot passed for Pine.", air);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate((state) => window.__emberisle.setState({ state }), mine);

  // Another seat's roll, with nobody playing it.
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    for (const p of st.players) p.kind = "human";
    st.current = st.players.find((p) => p.id !== g.getState().localId).id;
    st.seq += 100;
    g.setState({ state: st });
  });
  await say("Bot passed for Pine; Dune's turn.");
  const theirs = await read(page);
  check(`${tag}: another seat's turn is still told`, theirs.says === "Bot passed for Pine; Dune's turn." || (width < 768 && theirs.says === ""), theirs);
  await context.close();
}

try {
  await Promise.all([run(390, 844, true), run(1280, 720, false), run(844, 390, true)]);
} catch (e) {
  check("the proof ran to its end", false, String(e));
} finally {
  await browser.close();
  await vite.close();
}
console.log(failed ? `turn-said-once-prove: ${failed} FAILED` : "turn-said-once-prove: ok");
process.exit(failed ? 1 : 0);
