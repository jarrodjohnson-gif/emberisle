// Guards for TurnCountdown (finite clock skew, no timer_tick or timer_final after game over) and
// TakeFromBar (leaves the island alone on resolution; ignores a zero-height bar).
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { createGame } from "../src/lib/game/board.ts";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { applyAction } from "../src/lib/game/rules.ts";

let base = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 11 });
for (let guard = 0; base.phase !== "roll"; guard++) {
  assert.ok(guard < 300, "setup must reach first roll");
  const result = applyAction(base, base.current, chooseBotAction(base, base.current));
  assert.equal(result.error, undefined, "setup action must be legal");
  base = result.state;
}
base.players.sort((a, b) => a.id.localeCompare(b.id));
base.phase = "main";
base.current = "p0";
base.dice = [3, 4];
for (const player of base.players) player.kind = "human";

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const URL_ROOT = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const errors = [];
let browser;

try {
  browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`console.error: ${m.text()}`); });

  await page.addInitScript(() => {
    window.__plays = [];
    const proto = HTMLAudioElement.prototype;
    const origPlay = proto.play;
    proto.play = function () {
      try {
        const file = new URL(this.src).pathname.replace("/audio/", "").replace(".wav", "");
        window.__plays.push({ file, volume: this.volume, t: performance.now(), stack: new Error().stack });
      } catch {}
      return origPlay.call(this).catch(() => {});
    };
  });

  await page.goto(URL_ROOT);
  await page.waitForFunction(() => !!window.__emberisle);

  await page.evaluate((game) => {
    const api = window.__emberisle;
    api.getState().startAi();
    api.setState({
      state: game,
      localId: "p0",
      mode: "online",
      code: "K7QP",
      seatId: "s0",
      isHost: true,
      spectator: false,
      seats: [
        { id: "s0", name: "Ember", color: "#b3261e", host: true, ready: true, bot: false, away: false, player: "p0" },
        { id: "s1", name: "Tide", color: "#1d5fa7", host: false, ready: true, bot: false, away: false, player: "p1" },
      ],
      net: { act: () => true, close: () => {}, playAgain: () => {}, wantAgain: () => {}, ttt: () => {}, react: () => {} },
      tradeOpen: false,
      buildMode: "none",
      pendingPlace: null,
      howTo: false,
      costs: false,
      error: null,
      announcement: null,
      toast: null,
    });
  }, base);

  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointerdown")));

  // --- Check 1: TurnCountdown skew anomaly & game-over cleanup ---
  // 1a. Skew anomaly (-Infinity or NaN) does not fire immediate audio blast.
  await page.evaluate(() => {
    window.__plays = [];
    const now = Date.now();
    window.__emberisle.setState({
      clockSkew: -Infinity,
      turnTimer: { at: now, player: "p0", deadline: now + 3000, host: now },
    });
  });
  await page.waitForTimeout(100);
  const blastPlays = await page.evaluate(() => window.__plays.map((p) => p.file));
  assert.equal(
    blastPlays.filter((f) => f === "timer_final" || f === "timer_tick").length,
    0,
    "non-finite skew does not fire instant timer audio burst",
  );

  // The checks here and in 1b are about silence, so first the sound they listen for: a window left to run out ticks, then knocks.
  await page.evaluate(() => {
    window.__plays = [];
    const now = Date.now();
    window.__emberisle.setState({ clockSkew: 0, turnTimer: { at: now, player: "p0", deadline: now + 1500, host: now } });
  });
  await page.waitForFunction(() => window.__plays.some((p) => p.file === "timer_final"), null, { timeout: 10_000 })
    .catch(() => assert.fail("a turn window that runs out plays timer_final"));
  assert.ok(await page.evaluate(() => window.__plays.some((p) => p.file === "timer_tick")), "a turn window that runs out plays timer_tick first");
  await page.evaluate(() => window.__emberisle.setState({ turnTimer: null }));

  // 1b. Game transition to phase="over" within 400ms window does not play timer_final.
  // #2439: the old version armed a 300 ms deadline, slept 50 ms from the node side, then flipped the phase. On a slow runner the
  // deadline could pass first, so timer_final played legitimately. Now the deadline is 2 s away and the page itself flips the phase
  // in the same task that first sees fewer than 400 ms left (the window the cleanup in TurnCountdown.tsx treats as "about to
  // knock"). The flip only happens with time still on the clock, checked in that same task, so the deadline cannot pass between
  // the check and the flip. A starved page that sees the window too late (no time left) re-arms and tries again, up to 5 times.
  const flip = await page.evaluate(async () => {
    const api = window.__emberisle;
    for (let attempt = 1; attempt <= 5; attempt++) {
      window.__plays = [];
      const now = Date.now();
      const deadline = now + 2000;
      api.setState({ clockSkew: 0, turnTimer: { at: now, player: "p0", deadline, host: now } });
      while (deadline - Date.now() >= 400) await new Promise((r) => setTimeout(r, 1));
      const leftAtFlip = deadline - Date.now();
      if (leftAtFlip < 50) {
        // Too late to be "within the window before the deadline": drop this window and try a fresh one.
        api.setState({ turnTimer: null });
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const next = structuredClone(api.getState().state);
      next.phase = "over";
      next.winner = "p1";
      api.setState({ state: next });
      return { attempt, leftAtFlip, deadline };
    }
    return null;
  });
  assert.ok(flip, "1b found a moment to flip the phase inside the 400 ms window");
  // Wait until well past the deadline so a knock that should have been stood down would have played by now.
  await page.waitForFunction((d) => Date.now() > d + 300, flip.deadline);
  const overPlays = await page.evaluate(() => window.__plays.map((p) => p.file));
  assert.ok(overPlays.includes("timer_tick"), `1b: the window that was cut short had started ticking (${overPlays.join()})`);
  assert.equal(
    overPlays.filter((f) => f === "timer_final").length,
    0,
    "game-over transition does not play timer_final",
  );
  console.log("TurnCountdown: finite clock skew and game-over sound stand-down");

  // --- Check 2: TakeFromBar leaves the island alone on resolution (owner A, q1825-steal-bar) and ignores a zero-height bar ---
  // The bar measures itself once the chat overlap is known; on a slow layout pass that can miss, so offer the steal again.
  const takeBar = page.getByRole("group", { name: "The wayfarer takes a card" });
  const offerSteal = (game) => page.evaluate((g) => {
    const mainGame = structuredClone(g);
    mainGame.phase = "robber";
    mainGame.current = "p0";
    window.__emberisle.setState({ pendingSteal: null });
    window.__emberisle.setState({
      state: mainGame,
      chatOpen: true,
      pendingSteal: { hexId: "h1", kind: "moveRobber", targets: ["p1"] },
    });
  }, game);
  let heightSet = "";
  for (let attempt = 0; attempt < 4 && !heightSet; attempt++) {
    await offerSteal(base);
    await takeBar.waitFor();
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--active-prompt-height") !== "", null, { timeout: 10_000 }).catch(() => {});
    heightSet = await page.evaluate(() => document.documentElement.style.getPropertyValue("--active-prompt-height"));
  }
  assert.ok(heightSet && heightSet !== "0px", `active-prompt-height was set on chat overlap: ${heightSet}`);

  const chromeSeqBefore = await page.evaluate(() => window.__emberisle.getState().chromeSeq);
  await takeBar.getByRole("button", { name: /Tide/ }).click();
  await takeBar.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--active-prompt-height")), "", "active-prompt-height is removed on steal resolution");
  const chromeSeqAfter = await page.evaluate(() => window.__emberisle.getState().chromeSeq);
  assert.equal(chromeSeqAfter, chromeSeqBefore, "steal resolution does not re-measure the island (as on main)");

  // A bar that measures zero high (hidden) sets no prompt height.
  await page.addStyleTag({ content: '[role="group"][aria-label="The wayfarer takes a card"]{display:none !important}' });
  await page.evaluate((game) => {
    const mainGame = structuredClone(game);
    mainGame.phase = "robber";
    mainGame.current = "p0";
    window.__emberisle.setState({
      state: mainGame,
      chatOpen: true,
      pendingSteal: { hexId: "h1", kind: "moveRobber", targets: ["p1"] },
    });
  }, base);
  const hiddenBar = await page.evaluate(() => {
    const bar = document.querySelector('[role="group"][aria-label="The wayfarer takes a card"]');
    return bar && { h: bar.getBoundingClientRect().height, buttons: bar.querySelectorAll("button").length };
  });
  assert.ok(hiddenBar && hiddenBar.h === 0 && hiddenBar.buttons > 0, `the zero-height steal bar is mounted, hidden: ${JSON.stringify(hiddenBar)}`);
  await page.waitForTimeout(400);
  assert.equal(
    await page.evaluate(() => document.documentElement.style.getPropertyValue("--active-prompt-height")),
    "",
    "a zero-height steal bar sets no active-prompt-height",
  );
  console.log("TakeFromBar: no island re-measure on resolution, zero-height bar ignored");

  assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join("; ")}`);
  console.log("turn-timer-guards-prove: ok");
} finally {
  await browser?.close();
  await vite.close();
}
