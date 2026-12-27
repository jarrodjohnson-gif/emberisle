// #3445 (owner's pick, 2026-12-27): in practice a bot ends its turn as soon as its last move is made; the pauses between the
// moves you can see stay. Real time in a Vite page at 390x844, the store's own timers, hands and dice set by the proof:
// - a bot that only rolls: the roll comes after the usual pause, the turn ends at once, and the next bot rolls once the
//   dice have left;
// - a bot that builds: the build after the pause, the end at once; "Your turn" still leaves that build the pause on screen;
// - a bot with a table ask to make still asks after the pause, and does not end its turn over it;
// - the tray's event line and the screen-reader line keep a bot's last move for the pause, and so does the answer to its ask;
// - a roll that paid a person keeps the pause before the end, so the next roll does not take their goods before they fly.
// Run: npm run bot-turn-end-prove (SHOTS=1 writes docs/proofs/3445). Port from VITE_PORT, default 8745.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8745;
const SHOTS = !!process.env.SHOTS;
// The pause is 700 ms; a timer may fire late on a busy machine, never early.
const PAUSE_MIN = 650;
const AT_ONCE_MAX = 500;
let failures = 0;
const check = (ok, label, data) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) failures++;
};

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: SHOTS });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);

  // A real deal and setup, then the table stands still.
  await page.evaluate(async () => {
    const ai = await import("/src/lib/game/ai.ts");
    const store = window.__emberisle;
    const run = store.getState().runBots;
    store.setState({ runBots: () => {} });
    store.getState().startAi();
    for (let i = 0; i < 200; i++) {
      const g = store.getState().state;
      if (g && g.phase !== "rollOff" && !g.phase.startsWith("setup")) break;
      if (g) store.getState().dispatch(ai.chooseBotAction(g, g.current), g.current, true);
      await new Promise((r) => setTimeout(r, 0));
    }
    window.__ai = ai;
    window.__run = run;
    window.__base = store.getState().state;
    const face = crypto.getRandomValues.bind(crypto);
    window.__dice = [];
    crypto.getRandomValues = (buf) => (buf instanceof Uint32Array && buf.length === 1 && window.__dice.length ? ((buf[0] = window.__dice.shift() - 1), buf) : face(buf));
  });

  // Turn order is the deal's players: `first` moves after Ember, `last` moves before Ember.
  const { first, last: lastBot } = await page.evaluate(() => {
    const ids = window.__base.players.map((p) => p.id);
    const i = ids.indexOf("p0");
    return { first: ids[(i + 1) % ids.length], last: ids[(i + ids.length - 1) % ids.length] };
  });

  // Puts `seat` on the move with these hands and lets the store's own bots play until `done`. Returns each change of the game.
  const play = async (opts) => {
    // A "Your turn" still up from the run before is put away.
    await page.keyboard.press("Shift");
    return page.evaluate(async ({ seat, phase, hand, dice, alone, decline, rolled }) => {
      const store = window.__emberisle;
      const base = window.__base;
      const none = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
      store.setState({ runBots: () => {} });
      await new Promise((r) => setTimeout(r, 1500));
      const seq = store.getState().state.seq + 10;
      // `alone` leaves only Ember's buildings, so a roll gives the bot nothing to build with.
      const vertices = alone ? base.vertices.map((v) => (v.building && v.building.playerId !== "p0" ? { ...v, building: null } : v)) : base.vertices;
      const state = { ...base, vertices, seq, turn: seq, phase, current: seat, dice: rolled ?? null, lastProduction: [], trade: null, deck: [], players: base.players.map((p) => ({ ...p, resources: { ...none, ...(p.id === seat ? hand : {}) }, fortunes: [] })) };
      window.__dice = [...dice];
      const steps = [];
      let last = state;
      const start = performance.now();
      const stop = store.subscribe((s) => {
        if (s.state === last) return;
        const was = last;
        last = s.state;
        steps.push({ at: performance.now() - start, by: was.current, to: last.current, phase: last.phase, rolled: last.rolls !== was.rolls, paths: last.edges.filter((e) => e.path).length - was.edges.filter((e) => e.path).length });
      });
      // What the tray's line, the screen reader's line and the trade answer said, and for how long each said it.
      const texts = { tray: [], sr: [], answer: [] };
      const read = () => {
        const at = performance.now() - start;
        for (const [key, id] of [["tray", "log-line"], ["sr", "announce-log"], ["answer", "trade-outcome"]]) {
          const el = document.querySelector(`[data-testid="${id}"]`);
          const text = el && !el.hidden ? el.textContent : "";
          const was = texts[key].at(-1);
          if (was?.text === text) continue;
          if (was) was.for = Math.round(at - was.at);
          texts[key].push({ text, at });
        }
      };
      let answered = false;
      const watched = new MutationObserver(() => {
        read();
        if (decline && !answered && store.getState().offer) {
          answered = true;
          setTimeout(() => store.getState().answerTrade(false), 500);
        }
      });
      watched.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
      let pill = null;
      const seen = new MutationObserver(() => {
        if (pill === null && last.current === "p0" && document.querySelector('[data-testid="turn-moment"]')) pill = performance.now() - start;
      });
      seen.observe(document.body, { childList: true, subtree: true });
      // A change of runBots re-arms the app's timers, as a change of the game does.
      store.setState({ state, offer: null, buildMode: "none", runBots: window.__run });
      const end = performance.now() + 9000;
      while (performance.now() < end && !(store.getState().offer && !decline) && !(last.current === "p0" && (pill !== null || performance.now() - start > (steps.at(-1)?.at ?? 0) + 3000))) await new Promise((r) => setTimeout(r, 50));
      read();
      stop();
      seen.disconnect();
      watched.disconnect();
      const offer = store.getState().offer;
      store.setState({ runBots: () => {}, offer: null });
      return { steps, texts, pill, current: last.current, offer: offer ? { from: offer.from, after: performance.now() - start } : null };
    }, { phase: "roll", hand: {}, dice: [], ...opts });
  };

  // Every line that was replaced during a run stayed for the pause. The first is what stood before the run.
  const short = (spans, about) => spans.slice(1).filter((x) => x.for !== undefined && x.text && about.test(x.text) && x.for < PAUSE_MIN).map((x) => [x.text, x.for]);
  const said = (spans, about) => spans.filter((x) => about.test(x.text)).map((x) => [x.text, x.for]);

  // Three bots that only roll, nobody paid: no building stands on a 2 (dice 1 and 1) unless the deal put one there, so pick a total no building has.
  const totals = await page.evaluate(() => {
    const g = window.__base;
    const pipsOf = (mine) => new Set(g.vertices.filter((v) => v.building && (v.building.playerId === "p0") === mine).flatMap((v) => v.hexes).map((id) => g.hexes.find((h) => h.id === id)).filter((h) => h && h.id !== g.robberHex).map((h) => h.pip));
    const all = new Set([...pipsOf(true), ...pipsOf(false)]);
    return { quiet: [2, 3, 4, 5, 6, 8, 9, 10, 11, 12].find((n) => !pipsOf(true).has(n)), mine: [...pipsOf(true)].find(Boolean), all: [...all] };
  });
  const faces = (n) => [Math.min(6, n - 1), n - Math.min(6, n - 1)];
  check(!!totals.quiet && !!totals.mine, "the deal has a total that pays Ember and one that does not", totals);

  const quiet = await play({ seat: first, dice: [1, 2, 3].flatMap(() => faces(totals.quiet)) });
  if (SHOTS) {
    mkdirSync("docs/proofs/3445", { recursive: true });
    await page.screenshot({ path: "docs/proofs/3445/390x844-ember-turn-after-roll-only-bots.png" });
  }
  const s = quiet.steps;
  check(s.length === 6 && s.every((x, i) => x.rolled === (i % 2 === 0)) && quiet.current === "p0", "three bots that only roll: a roll and an end each, then Ember's turn", s.map((x) => [x.by, Math.round(x.at)]));
  const gaps = s.map((x, i) => Math.round(x.at - (i ? s[i - 1].at : 0)));
  check(gaps.filter((_, i) => i % 2 === 0).every((g) => g >= PAUSE_MIN), "each roll still waits the usual pause", gaps);
  check(gaps.filter((_, i) => i % 2 === 1).every((g) => g < AT_ONCE_MAX), "each roll-only turn ends at once", gaps);
  // The dice are up at least 900 ms (and fly home in 220 ms where there is a row to fly to): the next bot's roll waits for them, and no longer.
  const rolls = s.filter((x) => x.rolled).map((x) => Math.round(x.at));
  const apart = rolls.slice(1).map((at, i) => at - rolls[i]);
  check(apart.every((g) => g >= 880 && g < 1600), "the next roll waits for the last roll's dice to leave", apart);
  console.log(`     Ember's turn comes after ${Math.round(s.at(-1)?.at ?? 0)} ms (before #3445: six pauses, 4200 ms)`);

  check(said(quiet.texts.tray, /rolled/).length === 3 && short(quiet.texts.tray, /./).length === 0, "the tray line keeps each bot's roll for the pause", said(quiet.texts.tray, /./));
  check(said(quiet.texts.sr, /./).length >= 3 && short(quiet.texts.sr, /./).length === 0, "the screen-reader line keeps each bot's news for the pause", said(quiet.texts.sr, /./));
  check(/^Bot passed for /.test(quiet.texts.tray.at(-1).text) && /^Bot passed for /.test(quiet.texts.sr.at(-1).text), "on Ember's turn both lines say the last bot passed", [quiet.texts.tray.at(-1).text, quiet.texts.sr.at(-1).text]);

  const followed = await play({ seat: first, phase: "main", hand: { timber: 1, clay: 1 }, dice: faces(totals.quiet) });
  const built = /path/;
  check([followed.texts.tray, followed.texts.sr].every((t) => said(t, built).length === 1 && short(t, built).length === 0), "a build with another bot to follow stays on both lines for the pause", [said(followed.texts.tray, built), said(followed.texts.sr, built)]);

  const build = await play({ seat: lastBot, phase: "main", hand: { timber: 1, clay: 1 } });
  const [b, e] = build.steps;
  check([build.texts.tray, build.texts.sr].every((t) => said(t, /path/).length === 1 && short(t, /./).length === 0 && /^Bot passed for /.test(t.at(-1).text)), "the last bot's build stays on both lines for the pause, then the turn line", [said(build.texts.tray, /./), said(build.texts.sr, /./)]);
  check(build.steps.length === 2 && b.paths === 1 && e.by === lastBot && e.to === "p0", "a bot builds a path, then ends its turn", build.steps);
  check(b?.at >= PAUSE_MIN, "the build still waits the usual pause", b?.at);
  check(e && e.at - b.at < AT_ONCE_MAX, "the turn ends at once after it", e && e.at - b.at);
  check(build.pill !== null && build.pill - b.at >= PAUSE_MIN, '"Your turn" leaves the last build the pause on screen', { build: b?.at, pill: build.pill });

  // A small hand on which the first bot has something to ask the table and no move of its own.
  const hand = await page.evaluate((seat) => {
    const g = window.__base;
    const names = ["timber", "clay", "wool", "grain", "ore"];
    for (let n = 1; n < 4 ** 5; n++) {
      const hand = Object.fromEntries(names.map((r, i) => [r, Math.floor(n / 4 ** i) % 4]));
      const state = { ...g, phase: "main", current: seat, trade: null, deck: [], players: g.players.map((p) => (p.id === seat ? { ...p, resources: hand, fortunes: [] } : p)) };
      if (window.__ai.chooseTradeAsk(state, seat) && window.__ai.chooseBotAction(state, seat)?.type === "endTurn") return hand;
    }
    return null;
  }, first);
  check(!!hand, "a hand exists that asks the table and otherwise only ends the turn", hand);
  const ask = await play({ seat: first, phase: "main", hand });
  check(ask.offer?.from === first && ask.offer.after >= PAUSE_MIN && ask.steps.every((x) => x.to === first), "the ask still comes after the pause, with the turn still the bot's", ask);
  await page.evaluate(() => window.__emberisle.setState({ offer: null, declined: [] }));

  const answered = await play({ seat: first, phase: "main", hand, decline: true, rolled: faces(totals.quiet), dice: faces(totals.quiet) });
  const nobody = said(answered.texts.answer, /Nobody took it/);
  // It is up until it is replaced or, at the run's end, still there.
  check(nobody.length === 1 && (nobody[0][1] === undefined || nobody[0][1] >= PAUSE_MIN), '"Nobody took it." stays for the pause though the turn ends at once', { nobody, steps: answered.steps.map((x) => [x.by, x.to, Math.round(x.at)]) });

  const paid = await play({ seat: lastBot, dice: faces(totals.mine), alone: true });
  const [r, end] = paid.steps;
  check(r?.rolled && end?.to === "p0" && end.at - r.at >= PAUSE_MIN, "a roll that pays Ember keeps the pause before the turn ends", paid.steps);

  check(errors.length === 0, "no page or console errors", errors);
} finally {
  await browser.close();
  await vite.close();
}
if (failures) process.exit(1);
console.log("bot-turn-end-prove: PASS");
