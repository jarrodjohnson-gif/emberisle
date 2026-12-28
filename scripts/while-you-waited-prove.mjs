// #3236: as your turn starts, the tray's newest-event line says what your hand gained and lost since your last turn ended:
// "While you waited: +2 wood, −1 stone". A practice game at 390x844, 320x568, 844x390 and 1280x720; the setup and your own turns go through the
// store, and the bots play for real, with your hand topped up on a bot's turn so that a gain and a loss are sure:
// - the line's words are the real difference between the hand your turn left and the hand you have;
// - every good in sight is whole, with its word or the icon in the hand, and only a line with no room for five drops any, for a "…"; the tray stands where it stands with the usual line;
// - the Game log is unchanged, and your roll takes the line's place once the dice have landed, not before, also on a 7 that makes another seat discard;
// - with no change in the hand, and on your first turn, also after Play again, the line is not there.
// Run: npm run while-you-waited-prove [-- <folder for screenshots>].
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/while-you-waited";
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
const WORD = { timber: "wood", clay: "brick", wool: "sheep", grain: "wheat", ore: "stone" };
const LEAD = "While you waited: ";
// Written out here, not taken from the game: the hand's order, "+" for a gain and "−" for a loss.
const change = (was, now) => Object.keys(WORD).filter((r) => now[r] !== was[r]).map((r) => `${now[r] > was[r] ? "+" : "−"}${Math.abs(now[r] - was[r])} ${WORD[r]}`).join(", ");
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const read = (page) => page.evaluate(() => {
  const g = window.__emberisle.getState();
  const line = document.querySelector('[data-testid="log-line"]');
  const box = line.getBoundingClientRect();
  // The goods in sight, and whether each is whole: its amount with its word or its icon, inside the line's box.
  const goods = [...line.querySelectorAll("[data-waited-good]")].filter((g) => !g.hasAttribute("data-left-out"));
  const inside = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && r.top >= box.top - 2 && r.bottom <= box.bottom + 2;
  };
  const tray = document.querySelector("[data-hud-stack]").getBoundingClientRect();
  return {
    line: line.textContent, seen: line.checkVisibility({ visibilityProperty: true }), last: g.gameLog.at(-1)?.text, log: g.state.log.join("|"),
    size: getComputedStyle(line).fontSize,
    fit: line.dataset.fit, goods: goods.length,
    whole: goods.length > 0 && goods.every((g) => inside(g) && (inside(g.querySelector(".waited-word")) || inside(g.querySelector("svg")))),
    dots: inside(line.querySelector(".waited-more") ?? document.head),
    tip: document.querySelector('[data-testid="first-game-coach"] p')?.textContent ?? "", skipTips: !!document.querySelector("[data-coach-skip-slot] button"),
    dock: Math.round(document.querySelector('[data-testid="hand-dock"]').getBoundingClientRect().top),
    tray: [tray.top, tray.bottom].map(Math.round), phase: g.state.phase, hand: { ...g.state.players.find((p) => p.id === g.localId).resources },
  };
});

// Your roll, and what the line said while its dice were in the air: as the HUD draws again then, on each frame, and in the moment
// the dice land, before anything is drawn for it. That last one never misses, however slow the machine.
async function throwDice(page, dice) {
  // An earlier roll still on the screen would end this one's flight.
  await page.locator(".roll-moment").waitFor({ state: "detached" });
  return page.evaluate(async (dice) => {
    const { useMomentUp } = await import("/src/components/game/Dice.tsx");
    const g = window.__emberisle;
    const line = () => document.querySelector('[data-testid="log-line"]').textContent;
    const flying = () => !!useMomentUp.getState().before;
    const was = line(), said = [];
    const stop = useMomentUp.subscribe((s, p) => { if (p.before && !s.before) said.push(line()); });
    const thrown = [...(dice ?? [])];
    if (dice) crypto.getRandomValues = (a) => (a.fill(thrown.shift() - 1), a);
    g.getState().dispatch({ type: "roll" });
    delete crypto.getRandomValues;
    // Queued before the landing's own timer, so it always comes first.
    await new Promise((r) => setTimeout(r, 0));
    said.push(flying() ? line() : "the dice were never in the air");
    // The HUD draws again in mid-air, as a chat line or a reaction makes it.
    g.setState({ gameLog: [...g.getState().gameLog] });
    while (flying()) {
      await new Promise((r) => setTimeout(r, 0));
      if (flying()) said.push(line());
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    stop();
    return { was, said, phase: g.getState().state.phase };
  }, dice);
}

async function run(width, height, touch) {
  const tag = `${width}x${height}`;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(120_000);
  page.on("pageerror", (e) => check(`${tag}: no page error`, false, e.message));
  await page.addInitScript(() => localStorage.setItem("emberisle-name", "Jarrod"));
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  const setUp = () => page.waitForFunction(() => {
    const g = window.__emberisle.getState();
    const s = g.state;
    if (!s || s.current !== g.localId) return false;
    if (s.phase === "rollOff") g.dispatch({ type: "roll" });
    else if (s.phase === "setupSettle") g.dispatch({ type: "setupSettle", vertexId: g.highlights().vertices[0] });
    else if (s.phase === "setupRoad") g.dispatch({ type: "setupRoad", edgeId: g.highlights().edges[0] });
    return s.phase === "roll";
  }, null, { polling: 100 });
  await setUp();
  await settle(page);
  const first = await read(page);
  check(`${tag}: your first turn has no such line`, !first.line.includes(LEAD.trim()), first);

  // Roll and end this seat's turn, whatever the roll was; the hand the turn left.
  const endTurn = async () => {
    await page.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      const me = st.players.find((p) => p.id === g.getState().localId);
      // A roll of this seat's own that pays nobody (counted, as every game past its first roll has one), and one of each good to lose.
      st.phase = "main"; st.dice = [1, 1]; st.rolls = (st.rolls ?? 0) + 1; st.seq += 1;
      for (const r of Object.keys(me.resources)) { st.bank[r] += me.resources[r] - 1; me.resources[r] = 1; }
      g.setState({ state: st });
    });
    await settle(page);
    const hand = (await read(page)).hand;
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "endTurn" }));
    return hand;
  };
  const myRoll = () => page.waitForFunction(() => {
    const g = window.__emberisle.getState();
    const s = g.state;
    const owed = s.discardNeeded[g.localId] ?? 0;
    // A bot's 7 and a bot's offer are answered, so the turn comes round.
    if (g.offer && g.offer.from !== g.localId) g.answerTrade(false);
    if (s.phase === "discard" && owed > 0) {
      const mine = s.players.find((p) => p.id === g.localId).resources;
      const resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
      let left = owed;
      for (const r of Object.keys(resources)) { resources[r] = Math.min(left, mine[r]); left -= resources[r]; }
      g.dispatch({ type: "discard", resources });
    }
    return s.current === g.localId && s.phase === "roll";
  }, null, { polling: 100 }).catch(async (e) => {
    const at = await page.evaluate(() => { const g = window.__emberisle.getState(), s = g.state; return JSON.stringify({ current: s.current, phase: s.phase, owed: s.discardNeeded, offer: g.offer, trade: s.trade, log: s.log.slice(-6) }); });
    throw new Error(`${tag}: the turn did not come round: ${at} ${e}`);
  });

  const was = await endTurn();
  // On a bot's turn, on top of what the bots' rolls pay: two wood from the bank, and a stone back to it.
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    const me = st.players.find((p) => p.id === g.getState().localId);
    for (const [r, n] of [["timber", 2], ["ore", -1]]) { me.resources[r] += n; st.bank[r] -= n; }
    st.seq += 1;
    g.setState({ state: st });
  });
  await myRoll();
  // #3445: the last bot's move keeps the line for the usual pause first.
  await page.locator('[data-testid="log-line"][data-waited]').waitFor({ timeout: 5_000 }).catch(() => {});
  await settle(page);
  const back = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-waited.png`) });
  const diff = change(was, back.hand);
  check(`${tag}: the hand did change (${diff})`, diff !== "" && back.phase === "roll", { was, back });
  check(`${tag}: the line says the real difference`, back.line === LEAD + diff && back.seen, { was, back });
  check(`${tag}: its goods are whole, at 12 px`, back.whole && back.size === "12px", back);
  check(`${tag}: the Game log does not have it`, !back.log.includes("While you waited") && back.last.endsWith("Jarrod's turn."), back);

  // The bots stand still from here on.
  const hold = (change) => page.evaluate((change) => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    for (const p of st.players) p.kind = "human";
    const me = st.players.find((p) => p.id === g.getState().localId);
    Object.assign(me.resources, change);
    st.seq += 1;
    g.setState({ state: st });
  }, change);
  const base = { timber: 1, clay: 1, wool: 1, grain: 1, ore: 1 };
  check(`${tag}: your turn left one of each`, change(base, was) === "", was);
  await hold({ timber: 3, clay: 2, wool: 0, grain: 1, ore: 1 });
  await settle(page);
  const three = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-three.png`) });
  check(`${tag}: three goods are all there and whole`, three.line === `${LEAD}+2 wood, +1 brick, −1 sheep` && three.whole && three.goods === 3 && !three.dots, three);
  await hold({ timber: 3, clay: 2, wool: 2, grain: 0, ore: 0 });
  await settle(page);
  const five = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-five.png`) });
  check(`${tag}: five goods are ${width < 360 ? "whole, or left out whole for a \"…\"" : "all there and whole"}`,
    five.line === `${LEAD}+2 wood, +1 brick, +1 sheep, −1 wheat, −1 stone` && five.whole && (five.goods === 5 ? !five.dots : width < 360 && five.goods >= 3 && five.dots), five);
  await hold(was);
  await settle(page);
  const same = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-same.png`) });
  check(`${tag}: with the same hand there is no such line`, !same.line.includes(LEAD.trim()), same);
  check(`${tag}: the tray stands where it does without it`, [back, three, five].every((s) => s.tray.join() === same.tray.join()), { back: back.tray, three: three.tray, five: five.tray, same: same.tray });

  // Sideways the first-game tip and this line share one place (#3342): the line has it first, and the tip comes once it goes.
  if (width === 844) {
    check(`${tag}: no tip and no Skip tips while the line is up`, [back, three, five].every((s) => !s.tip && !s.skipTips), { back, three, five });
    check(`${tag}: once the line goes, the win tip and its Skip stand there`, same.tip.startsWith("Tip · First to ") && same.skipTips && !same.seen, same);
    check(`${tag}: the hand below stays where it is as they swap`, [back, three, five].every((s) => s.dock === same.dock), [back.dock, three.dock, five.dock, same.dock]);
  }

  await hold({ timber: was.timber + 2 });
  // #3234: with motion on, your own dice are in the air for a moment, and the line says the same until they land.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await settle(page);
  const air = await throwDice(page);
  check(`${tag}: the line stays the same while your dice are in the air`, air.was === `${LEAD}+2 wood` && air.said.length > 0 && air.said.every((t) => t === air.was), air);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await settle(page);
  const rolled = await read(page);
  check(`${tag}: your roll takes its place`, !rolled.line.includes(LEAD.trim()) && rolled.phase !== "roll", rolled);
  if (width === 844 && rolled.phase === "main") check(`${tag}: and the next tip comes with it`, rolled.tip.startsWith("Tip · ") && rolled.skipTips, rolled);

  // A 7 that makes another seat discard: the table waits for that seat at once, and the line still says the same in mid-air.
  const next = (change) => page.evaluate((change) => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    for (const p of st.players) p.id === g.getState().localId ? Object.assign(p.resources, change.hand) : p.resources.ore = 9;
    Object.assign(st, { phase: change.phase, current: g.getState().localId, dice: [1, 1], discardNeeded: {}, rolls: st.rolls + change.rolls, seq: st.seq + 1 });
    g.setState({ state: st, gameLog: [...g.getState().gameLog, { text: "Bot passed for Pine; Jarrod's turn.", at: Date.now() }] });
  }, change);
  await next({ phase: "main", hand: was, rolls: 1 });
  await settle(page);
  await next({ phase: "roll", hand: { ...was, timber: was.timber + 2 }, rolls: 0 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await settle(page);
  const seven = await throwDice(page, [3, 4]);
  check(`${tag}: the line stays the same in mid-air when another seat must discard`, seven.phase === "discard" && seven.was === `${LEAD}+2 wood` && seven.said.length > 0 && seven.said.every((t) => t === seven.was), seven);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await settle(page);
  const landed = await read(page);
  check(`${tag}: a 7 takes its place once the dice have landed`, landed.line === "Jarrod rolled 7!", landed);

  // A new game under the same Hud, as Play again deals it: its first turn says nothing of the old game's hand.
  if (width === 390) {
    await endTurn();
    await page.evaluate(() => {
      const g = window.__emberisle;
      g.setState({ state: { ...g.getState().state, phase: "over", winner: g.getState().localId } });
      g.getState().startAi();
    });
    await setUp();
    await page.evaluate(() => { const g = window.__emberisle; g.setState({ gameLog: [...g.getState().gameLog, { text: "Bot passed for Pine; Jarrod's turn.", at: Date.now() }] }); });
    // #3445: read once that line has taken its turn on the tray, not while the one before it is still held.
    await page.getByTestId("log-line").filter({ hasText: "Bot passed for Pine" }).waitFor({ timeout: 3_000 }).catch(() => {});
    await settle(page);
    const again = await read(page);
    check(`${tag}: after Play again your first turn has no such line`, again.phase === "roll" && !again.line.includes(LEAD.trim()), again);
  }
  await context.close();
}

try {
  await Promise.all([run(390, 844, true), run(844, 390, true)]);
  await Promise.all([run(320, 568, true), run(1280, 720, false)]);
} catch (e) {
  check("the proof ran to its end", false, String(e));
} finally {
  await browser.close();
  await vite.close();
}
console.log(failed ? `while-you-waited-prove: ${failed} FAILED` : "while-you-waited-prove: ok");
process.exit(failed ? 1 : 0);
