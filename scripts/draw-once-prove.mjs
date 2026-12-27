// #3385: the host sends a move as a message for each log line and then its state. The lines wait for that state, so the page
// draws once for the move and not once for every line.
// The real page, store and table client run on a WebSocket stand-in that delivers each message in a task of its own, as a
// browser does. scripts/fixtures/bot-round.json is one round recorded from the real host (one person, three bots): the
// messages after the person's End turn. It plays twice, on a fresh page each time:
//   apart: each message comes long after the last, so each is drawn by itself. This is what the page did before #3385 even
//   when they came together;
//   together: all of them come at once, as the host sends them.
// Both times the live region for screen readers is given every line, once and in order.
// Together must render at least five times fewer components, and end on the same state and log with the same sound cues.
// Then: two rolls that come at once are each read out for the player who rolled; a line with no state behind it still shows,
// also when the connection drops right after it; a state waits for nothing; a table left takes its waiting line with it.
// Run: npm run draw-once-prove
import { readFileSync } from "node:fs";
import { createServer } from "vite";
import { PROTO } from "../src/lib/net/proto.ts";
import { chromium } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8747;
const { before, round } = JSON.parse(readFileSync(new URL("./fixtures/bot-round.json", import.meta.url), "utf8"));
before[0].proto = PROTO;

let checks = 0;
let failures = 0;
function check(ok, label, data) {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`);
}

// Every cue the page asks for, before the sound module decides whether it may be heard.
const cues = {
  name: "draw-once-cues",
  enforce: "pre",
  transform(source, id) {
    if (!id.split("?")[0].endsWith("/src/lib/sound.ts")) return;
    const anchor = "export function play(name: SoundName, volume = 1, category = soundCategory(name)) {";
    if (source.split(anchor).length !== 2) throw new Error("sound.ts play anchor changed");
    return { code: source.replace(anchor, `${anchor} (window as any).__cues?.push(name);`), map: null };
  },
};
const vite = await createServer({ plugins: [cues], server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// Installed before the app: the socket stand-in, and a count of the components React renders.
function install() {
  window.__cues = [];
  window.__renders = 0;
  const FUNCTIONS = new Set([0, 1, 11, 14, 15]);
  const PERFORMED_WORK = 1;
  const count = (fiber) => {
    for (; fiber; fiber = fiber.sibling) {
      if (FUNCTIONS.has(fiber.tag) && fiber.flags & PERFORMED_WORK) window.__renders++;
      if (!fiber.alternate || fiber.child !== fiber.alternate.child) count(fiber.child);
    }
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
    onCommitFiberRoot: (_id, root) => count(root.current.child),
  };
  const task = () => new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => { port1.close(); done(); };
    port2.postMessage(0);
  });
  // A frame's draw is over once the tasks it asked for have run.
  window.__settle = async () => { for (let i = 0; i < 6; i++) await task(); };
  window.WebSocket = class {
    readyState = 0;
    onopen = null;
    onmessage = null;
    onclose = null;
    constructor() {
      window.__sock = this;
      void task().then(() => { this.readyState = 1; this.onopen?.({}); });
    }
    send() {}
    close() { this.readyState = 3; }
    // One task a frame, all of them queued now. As in a browser, a socket closed meanwhile delivers no more.
    waiting(frames) {
      const { port1, port2 } = new MessageChannel();
      const left = [...frames];
      port1.onmessage = () => { const data = left.shift(); if (this.readyState === 1) this.onmessage?.({ data }); };
      for (const _ of frames) port2.postMessage(0);
    }
    lose() { this.readyState = 3; this.onclose?.({}); }
  };
}

const errors = [];
async function table() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(install);
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle);
  await page.evaluate(() => {
    // Nothing here looks at the island.
    window.__isle.renderer.render = () => {};
    window.__emberisle.getState().joinTable("ABCD");
  });
  await page.waitForFunction(() => window.__sock?.readyState === 1);
  await page.evaluate((frames) => window.__sock.waiting(frames), before.map((f) => JSON.stringify(f)));
  await page.waitForFunction(() => window.__emberisle.getState().state && document.querySelector('[data-testid="announce-roll"]'));
  // Lazy panels and the arrival cues are in before anything is counted.
  await page.waitForLoadState("networkidle");
  return page;
}

const seen = () => {
  const { state, gameLog, legal, lobbyLog } = window.__emberisle.getState();
  return { state, legal, lobbyLog, log: gameLog.map((l) => l.text) };
};

try {
  const frames = round.map((f) => JSON.stringify(f));
  const last = round.findLast((f) => f.type === "state").game;
  const runs = {};
  for (const how of ["apart", "together"]) {
    const page = await table();
    runs[how] = await page.evaluate(async ({ frames, how }) => {
      window.__cues.length = window.__renders = 0;
      const region = document.querySelector('[data-testid="announce-log"]');
      const heard = [];
      const ear = new MutationObserver(() => region.textContent && heard.push(region.textContent));
      ear.observe(region, { childList: true, subtree: true, characterData: true });
      let commits = 0;
      const stop = window.__emberisle.subscribe(() => commits++);
      if (how === "together") {
        window.__sock.waiting(frames);
        for (let i = 0; i < frames.length; i++) await window.__settle();
      } else for (const f of frames) {
        window.__sock.waiting([f]);
        await window.__settle();
        await new Promise((r) => setTimeout(r, 80));
      }
      stop();
      ear.disconnect();
      return { renders: window.__renders, changes: commits, heard };
    }, { frames, how });
    // A cue may be asked for a little later, behind another one.
    await page.waitForTimeout(1500);
    Object.assign(runs[how], await page.evaluate(seen), { cues: await page.evaluate(() => window.__cues) });
    await page.close();
  }
  const { apart, together } = runs;
  check(frames.length >= 15, "the recorded round is a long one", frames.length);
  check(together.renders > 0 && together.renders * 5 <= apart.renders, "a round that comes at once renders at least 5 times fewer components", { apart: apart.renders, together: together.renders });
  check(together.state.seq === last.seq && JSON.stringify(together.state) === JSON.stringify(apart.state), "the same final state", together.state.seq);
  check(JSON.stringify(together.legal) === JSON.stringify(apart.legal), "the same legal moves");
  const said = round.filter((f) => f.type === "log").map((f) => f.text);
  check(JSON.stringify(together.log.slice(-said.length)) === JSON.stringify(said), "every log line is there, in the host's order", said.length);
  check([apart, together].every((r) => r.heard.join(" ") === said.join(" ")), "a screen reader is given every line once, in order, both ways", { apart: apart.heard.length, together: together.heard.length });
  check(JSON.stringify(together.log) === JSON.stringify(apart.log) && together.lobbyLog === apart.lobbyLog, "the same game log");
  check(together.cues.length > 0 && JSON.stringify(together.cues) === JSON.stringify(apart.cues), "every sound cue is still asked for, in the same order", { apart: apart.cues, together: together.cues });

  // Two players each roll and move on, and all of it comes at once.
  const page = await table();
  const start = before.findLast((f) => f.type === "state");
  const push = (game) => JSON.stringify({ ...start, feed: undefined, game: { ...start.game, ...game } });
  const { seq, rolls, players } = start.game;
  const [one, two, three] = players.filter((p) => p.id !== start.you);
  const line = (text) => JSON.stringify({ type: "log", text });
  const rollsFrames = [
    line("The page is busy."),
    push({ dice: null, phase: "roll", current: one.id }),
    push({ seq: seq + 1, rolls: rolls + 1, dice: [2, 3], phase: "main", current: one.id }),
    push({ seq: seq + 2, rolls: rolls + 1, dice: null, phase: "roll", current: two.id }),
    push({ seq: seq + 3, rolls: rolls + 2, dice: [4, 6], phase: "main", current: two.id }),
    push({ seq: seq + 4, rolls: rolls + 2, dice: null, phase: "roll", current: three.id }),
  ];
  const read = await page.evaluate(async (frames) => {
    const el = document.querySelector('[data-testid="announce-roll"]');
    const read = [];
    window.__cues.length = 0;
    new MutationObserver(() => el.textContent && el.textContent !== read.at(-1) && read.push(el.textContent)).observe(el, { childList: true, subtree: true, characterData: true });
    window.__sock.waiting(frames);
    for (let i = 0; i < frames.length + 2; i++) await window.__settle();
    return { read, seq: window.__emberisle.getState().state.seq, cues: window.__cues };
  }, [...rollsFrames, JSON.stringify({ type: "chat", id: 1, seat: "s1", player: one.id, name: one.name, color: one.color, text: "Hello", at: 0 })]);
  check(JSON.stringify(read.read) === JSON.stringify([`${one.name} rolled 2 and 3: 5.`, `${two.name} rolled 4 and 6: 10.`]), "each roll is read out for the player who made it", read.read);
  // The island's own ticks for the hexes that pay come later, off its clock.
  const asked = read.cues.filter((c) => c !== "gain_tick");
  check(JSON.stringify(asked) === JSON.stringify(["dice_land", "dice_land", "chat_recv"]), "with a sound for each roll and for the chat line behind them", asked);
  check(read.seq === seq + 4, "and the page ends on the newest state", read.seq);

  // A line with no state behind it, and then the connection drops.
  const dropped = await page.evaluate(async (frame) => {
    const lines = () => window.__emberisle.getState().gameLog.filter((l) => l.text === "Pine is back.").length;
    window.__sock.onmessage({ data: frame });
    const early = lines();
    window.__sock.lose();
    await new Promise((r) => setTimeout(r, 500));
    return { early, late: lines(), lobby: window.__emberisle.getState().lobbyLog, toast: window.__emberisle.getState().toast };
  }, line("Pine is back."));
  check(dropped.early === 0 && dropped.late === 1 && dropped.lobby === "Pine is back." && dropped.toast?.startsWith("Reconnecting"), "a line with no state behind it shows by itself, also when the connection drops", dropped);
  await page.close();

  const alone = await table();
  const now = await alone.evaluate(([text, frame]) => {
    window.__sock.onmessage({ data: text });
    window.__sock.onmessage({ data: frame });
    const s = window.__emberisle.getState();
    return { seq: s.state.seq, last: s.gameLog.at(-1).text };
  }, [line("Ember builds."), push({ seq: seq + 1 })]);
  check(now.seq === seq + 1 && now.last === "Ember builds.", "a state is taken at once, with the line ahead of it already in the log", now);
  await alone.close();

  const leaving = await table();
  const left = await leaving.evaluate(async (frame) => {
    window.__sock.onmessage({ data: frame });
    window.__emberisle.getState().goTitle();
    await new Promise((r) => setTimeout(r, 500));
    const s = window.__emberisle.getState();
    return { screen: s.screen, log: s.gameLog, lobby: s.lobbyLog };
  }, line("Too late."));
  check(left.screen === "title" && left.log.length === 0 && left.lobby === "", "a table left takes its waiting line with it", left);
  await leaving.close();
  check(errors.length === 0, "no page errors", errors);
} finally {
  await browser.close();
  await vite.close();
}
if (failures) {
  console.error(`draw-once-prove: ${failures} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`draw-once-prove: ok, ${checks} checks`);
process.exit(0);
