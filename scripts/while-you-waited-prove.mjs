// #3236: as your turn starts, the tray's newest-event line says what your hand gained and lost since your last turn ended:
// "While you waited: +2 wood, -1 stone". A practice game at 390x844, 844x390 and 1280x720; the setup and your own turns go through the
// store, and the bots play for real, with your hand topped up on a bot's turn so that a gain and a loss are sure:
// - the line's words are the real difference between the hand your turn left and the hand you have;
// - all the goods are in sight, not cut, and the tray stands where it stands with the usual line;
// - the Game log is unchanged, and your roll takes the line's place;
// - with no change in the hand, and on your first turn, the line is not there.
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
// Written out here, not taken from the game: the hand's order, "+" for a gain and "-" for a loss.
const change = (was, now) => Object.keys(WORD).filter((r) => now[r] !== was[r]).map((r) => `${now[r] > was[r] ? "+" : "-"}${Math.abs(now[r] - was[r])} ${WORD[r]}`).join(", ");
const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const read = (page) => page.evaluate(() => {
  const g = window.__emberisle.getState();
  const line = document.querySelector('[data-testid="log-line"]');
  const box = line.getBoundingClientRect();
  const goods = line.querySelector(".tray-waited-goods");
  const part = goods?.getBoundingClientRect();
  const tray = document.querySelector("[data-hud-stack]").getBoundingClientRect();
  return {
    line: line.textContent, seen: line.checkVisibility({ visibilityProperty: true }), last: g.gameLog.at(-1)?.text, log: g.state.log.join("|"),
    size: getComputedStyle(line).fontSize,
    whole: !!part && part.left >= box.left - 0.5 && part.right <= box.right + 0.5 && part.top >= box.top - 0.5 && part.bottom <= box.bottom + 0.5 && goods.scrollWidth <= goods.clientWidth + 1,
    tray: [tray.top, tray.bottom].map(Math.round), phase: g.state.phase, hand: { ...g.state.players.find((p) => p.id === g.localId).resources },
  };
});

async function run(width, height, touch) {
  const tag = `${width}x${height}`;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(90_000);
  page.on("pageerror", (e) => check(`${tag}: no page error`, false, e.message));
  await page.addInitScript(() => localStorage.setItem("emberisle-name", "Jarrod"));
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => {
    const g = window.__emberisle.getState();
    const s = g.state;
    if (!s || s.current !== g.localId) return false;
    if (s.phase === "rollOff") g.dispatch({ type: "roll" });
    else if (s.phase === "setupSettle") g.dispatch({ type: "setupSettle", vertexId: g.highlights().vertices[0] });
    else if (s.phase === "setupRoad") g.dispatch({ type: "setupRoad", edgeId: g.highlights().edges[0] });
    return s.phase === "roll";
  }, null, { polling: 100 });
  await settle(page);
  const first = await read(page);
  check(`${tag}: your first turn has no such line`, !first.line.includes(LEAD.trim()), first);

  // Roll and end this seat's turn, whatever the roll was; the hand the turn left.
  const endTurn = async () => {
    await page.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      const me = st.players.find((p) => p.id === g.getState().localId);
      // A roll of this seat's own that pays nobody, and one of each good to lose.
      st.phase = "main"; st.dice = [1, 1]; st.seq += 1;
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
      const give = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
      let left = owed;
      for (const r of Object.keys(give)) { give[r] = Math.min(left, mine[r]); left -= give[r]; }
      g.dispatch({ type: "discard", give });
    }
    return s.current === g.localId && s.phase === "roll";
  }, null, { polling: 100 });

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
  await settle(page);
  const back = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-waited.png`) });
  const diff = change(was, back.hand);
  check(`${tag}: the hand did change (${diff})`, diff !== "" && back.phase === "roll", { was, back });
  check(`${tag}: the line says the real difference`, back.line === LEAD + diff && back.seen, { was, back });
  check(`${tag}: its goods are all in sight, at 12 px`, back.whole && back.size === "12px", back);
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
  await hold({ timber: was.timber + 2, clay: was.clay + 1, wool: was.wool - 1, grain: was.grain, ore: was.ore });
  await settle(page);
  const three = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-three.png`) });
  check(`${tag}: three goods are whole too`, three.line === `${LEAD}+2 wood, +1 brick, -1 sheep` && three.whole, three);
  await hold(was);
  await settle(page);
  const same = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-same.png`) });
  check(`${tag}: with the same hand there is no such line`, !same.line.includes(LEAD.trim()), same);
  check(`${tag}: the tray stands where it does without it`, [back, three].every((s) => s.tray.join() === same.tray.join()), { back: back.tray, three: three.tray, same: same.tray });

  await hold({ timber: was.timber + 2 });
  await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
  await settle(page);
  const rolled = await read(page);
  check(`${tag}: your roll takes its place`, !rolled.line.includes(LEAD.trim()) && rolled.phase !== "roll", rolled);
  await context.close();
}

try {
  await Promise.all([run(390, 844, true), run(844, 390, true), run(1280, 720, false)]);
} catch (e) {
  check("the proof ran to its end", false, String(e));
} finally {
  await browser.close();
  await vite.close();
}
console.log(failed ? `while-you-waited-prove: ${failed} FAILED` : "while-you-waited-prove: ok");
process.exit(failed ? 1 : 0);
