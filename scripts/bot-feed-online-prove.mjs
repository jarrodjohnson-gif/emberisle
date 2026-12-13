// #725, leaf 4 of docs/design/bot-event-feed.md: online bot moments in the browser, on a real host. A table of Ember (this
// browser tab), one bot seat and Pine (a table.ts client in this process), with a watcher in a second tab. The host runs
// with bot-feed-online-hook.mjs, which writes every commit it applies to stderr: the host's applied order, read apart from
// the feed. Ember and Pine are played by the practice bot's own choices and answer No to every ask.
//   1. A real game through setup and on into the main phase. In both tabs: every event carries exactly its kind's public
//      keys (no hand, fortune identity or stolen good), every bot event is a host commit in the host's applied order, the
//      bot moment queue gets one host-event line per event in that order and never a fallback summary, the lines on screen
//      come in that order and every line the queue ran in full was on screen, and in every frame with a line up its board cue
//      is exactly its targets (bot-cues.ts). The watcher gets the same events and the same lines as the seat.
//   2. The two-path order case (section 5) online: the host is stopped, the saved room is set at Ember's main phase with the
//      bot next and able to lay two paths A and B, and the host restarted twice, once forcing A then B and once B then A.
//      Ember ends the turn; in both tabs the lines come A then B, then B then A, matching the host's
//      applied order, while the two histories end in the same board, hands, seq and log.
// The watcher's island stops drawing once it is on the board (as in watch-ui-prove), so the seat's frames keep up under
// software GL; its cue layer is still set and cleared with each line, and that is what is read.
// Zero console errors, apart from the browser's own notice of each deliberate host stop. Run: npm run bot-feed-online-prove
// (SHOTS=<dir> also writes a 2x screenshot of the watcher as the bot lays its first path in part 2; the watcher's island then
// keeps drawing, so that run is slower).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { EVENT_KEYS } from "../src/lib/game/feed.ts";
import { applyAction, legalRoads } from "../src/lib/game/rules.ts";
import { connectTable } from "../src/lib/net/table.ts";

const STEP_MS = 90_000;
const PORT = Number(process.env.VITE_PORT) || 8725;
const SHOTS = process.env.SHOTS;
const LINE_MS = 1250;

let failures = 0;
function check(ok, label, data) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, what, ms = STEP_MS) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await cond();
    if (got) return got;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

// --- The host, in a temp rooms folder. `applied` is its applied order, one entry per commit, tagged with the run.
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
process.on("exit", () => rmSync(ROOMS_DIR, { recursive: true, force: true }));
const applied = [];
let host = null;
let hostPort = 0;
let run = 0;
async function startHost(env = {}) {
  run++;
  host = spawn(process.execPath, ["--import", "./register.mjs", "--import", "../scripts/bot-feed-online-hook.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: String(hostPort), ACT_RATE: "1000", ACT_CAP: "1000", TURN_MS: "600000", BOT_ANSWER_MS: "5", PEOPLE_FIRST_MS: "1500", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results`, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tag = run;
  let rest = "";
  host.stderr.on("data", (d) => {
    const lines = (rest + d).split("\n");
    rest = lines.pop();
    for (const l of lines) {
      if (l.startsWith("applied ")) applied.push({ run: tag, ...JSON.parse(l.slice(8)) });
      else if (l.trim()) console.error(`host: ${l}`);
    }
  });
  hostPort = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
    host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
}
// SIGTERM flushes every dirty room before the host exits.
async function stopHost() {
  const h = host;
  host = null;
  h.kill("SIGTERM");
  if (h.exitCode === null) await once(h, "exit");
}
process.on("exit", () => host?.kill("SIGKILL"));
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
await startHost();

// --- The app, with the bot line queue in view (Vite only, never in a build): every moment it is given, and every line it
// puts up and when that line ends.
const hook = {
  name: "bot-feed-online-proof-hook",
  enforce: "pre",
  transform(source, id) {
    if (!id.split("?")[0].endsWith("/src/components/game/BotMoment.tsx")) return;
    const anchor = "const queue = useMemo(() => createBotMomentQueue(setView), []);";
    if (source.split(anchor).length !== 2) throw new Error("BotMoment proof anchor changed");
    const wrapped = `const queue = useMemo(() => {
      const q = createBotMomentQueue((v) => { window.__botView?.(v); setView(v); });
      const add = q.add;
      q.add = (m) => { window.__adds.push({ ...m }); add(m); };
      const block = q.block;
      q.block = (on) => { if (on && q.view().shown) window.__cuts.push(q.view().shown.line.id); block(on); };
      return q;
    }, []);
    window.__botQueue = queue;`;
    return { code: source.replace(anchor, wrapped), map: null };
  },
};
const vite = await createServer({ plugins: [hook], server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
for (let tries = 0; ; tries++) {
  try {
    await vite.listen();
    break;
  } catch (e) {
    if (e.code !== "EADDRINUSE" || tries >= 240) throw e;
    if (tries === 0) console.log(`port ${PORT} busy, waiting`);
    await sleep(500);
  }
}
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];

// Installed before the app. `__wire`: every state the tab's socket receives, with its envelope. `__adds`: every moment the
// queue is given. `__shownLog`: every line the queue puts up, and when it ends. `__rec`: each frame, the line on the page,
// the queue's line and the board's cue, as bot-moments-prove samples them.
function recorder() {
  window.__wire = [];
  window.__adds = [];
  window.__shownLog = [];
  window.__cuts = [];
  const Native = window.WebSocket;
  window.WebSocket = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (e) => {
        try {
          const m = JSON.parse(e.data);
          if (m.type === "welcome") window.__wire.push({ welcome: true });
          if (m.type === "state") window.__wire.push({ seq: m.game.seq, feed: m.feed ?? null });
        } catch {}
      });
    }
  };
  window.__botView = (v) => {
    const last = window.__shownLog.at(-1);
    const id = v.shown?.line.id ?? null;
    if (last && last.end === null && last.id !== id) last.end = performance.now();
    if (id && last?.id !== id) window.__shownLog.push({ id, at: v.shown.at, end: null, more: v.shown.line.more ?? null });
  };
  const r = (window.__rec = { lines: [], bad: [], stray: [], many: 0 });
  const frame = () => {
    const all = document.querySelectorAll('[data-testid="bot-moment"]');
    if (all.length > 1) r.many++;
    const dom = all[0]?.dataset.line ?? null;
    const shown = window.__botQueue?.view().shown ?? null;
    const cues = window.__isle?.cues;
    const req = cues?.req ?? null;
    const drawn = cues?.group.children.length ?? 0;
    if (dom && shown?.line.id === dom) {
      const { line, at } = shown;
      const color = window.__emberisle.getState().state?.players.find((p) => p.id === line.actor)?.color;
      let l = r.lines.at(-1);
      if (l?.id !== dom) r.lines.push((l = { id: dom, text: all[0].textContent, targets: line.targets, frames: 0, cued: 0 }));
      l.frames++;
      if (line.targets.length) {
        const ok = req && req.epoch === line.epoch && req.until === at + 1250 && req.color === color && JSON.stringify(req.targets) === JSON.stringify(line.targets) && drawn === 3 * line.targets.length;
        if (ok) l.cued++;
        else if (performance.now() < at + 1250 || req) r.bad.push({ id: dom, text: l.text, targets: req?.targets, drawn });
      } else if (req || drawn) r.bad.push({ id: dom, text: l.text, untargeted: true, drawn });
    } else if (!dom && (req || drawn)) r.stray.push({ shown: shown?.line.id ?? null, drawn, targets: req?.targets });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// The browser's own console line when the host it was talking to stops on purpose (part 2) is not an app error.
let stopping = false;
async function tab(name, view, scale = 1) {
  const ctx = await browser.newContext({ viewport: { width: view.width, height: view.height }, hasTouch: !!view.touch, isMobile: !!view.touch, deviceScaleFactor: scale });
  const page = await ctx.newPage();
  const keep = (text) => !(stopping && /WebSocket connection to .* failed/.test(text)) && errors.push(`${name}: ${text}`);
  page.on("console", (m) => m.type() === "error" && keep(m.text()));
  page.on("pageerror", (e) => keep(String(e)));
  await page.addInitScript(recorder);
  await page.addInitScript((n) => localStorage.setItem("emberisle-name", n), name);
  await page.goto(`http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`);
  await page.waitForFunction(() => window.__emberisle);
  return { name, page, ctx };
}
const store = (t, fn, arg) => t.page.evaluate(fn, arg);
// The watcher's island stops drawing once it is on the board, as in watch-ui-prove: under software GL a second live canvas
// starves the seat's frames. Its cue layer is still set and cleared with each line (BotMoment.tsx), and that is what is read.
const still = (t) => SHOTS ? null : until(() => store(t, () => !!window.__isle && (window.__isle.renderer.setAnimationLoop(null), true)), `${t.name}'s island`);

// Ember's seat, played in the page through the store: the practice bot's choice, End turn when the host refuses it, No to
// every ask. `__drive.holdMain` stops it at the start of its own main phase; `__drive.off` stops it acting at all.
function driver() {
  window.__drive = { holdMain: false, off: false, acted: -1, errSeq: 0, passed: -1, answered: null };
  (async () => {
    const { chooseBotAction } = await import("/src/lib/game/ai.ts");
    for (;;) {
      await new Promise((r) => setTimeout(r, 100));
      const d = window.__drive;
      const s = window.__emberisle.getState();
      const st = s.state;
      if (!st || st.phase === "over" || !s.legal || s.spectator) continue;
      if (s.offer && s.offer.from !== s.localId && d.answered !== s.offer.tradeId) {
        d.answered = s.offer.tradeId;
        s.answerTrade(false);
      }
      const l = s.legal;
      const mine = st.phase === "discard" ? (l.discard ?? 0) > 0 : st.current === s.localId && l.actions.length + l.path.length + l.outpost.length + l.stronghold.length + l.wayfarer.length > 0;
      if (!mine || d.off || (d.holdMain && st.phase === "main" && st.current === s.localId)) continue;
      if (d.acted === st.seq) {
        if (s.errorSeq > d.errSeq && d.passed !== st.seq && st.phase === "main") {
          d.passed = st.seq;
          s.dispatch({ type: "endTurn" });
        }
        continue;
      }
      d.acted = st.seq;
      d.errSeq = s.errorSeq;
      s.dispatch(chooseBotAction({ ...st, deck: Array.from({ length: st.deckLeft ?? 0 }) }, s.localId) ?? { type: "endTurn" });
    }
  })();
}

// Pine's seat: a table.ts client here, played the same way. `hold` stops it acting; it always answers No to an ask.
function nodeSeat(name) {
  const p = { name, state: null, legal: null, you: null, code: null, welcomes: 0, acted: -1, passed: -1, hold: true };
  const step = () => {
    if (p.hold || !p.state || p.state.phase === "over" || !p.legal) return;
    const g = p.state;
    const mine = g.phase === "discard" ? p.legal.discard > 0 : g.current === p.you;
    if (!mine || p.acted === g.seq) return;
    p.acted = g.seq;
    p.t.act(chooseBotAction({ ...g, deck: Array.from({ length: g.deckLeft ?? 0 }) }, p.you) ?? { type: "endTurn" });
  };
  p.t = connectTable(`ws://127.0.0.1:${hostPort}`, {
    welcome: (m) => {
      p.code = m.code;
      p.welcomes++;
    },
    state: (m) => {
      p.state = m.game;
      p.legal = m.legal;
      p.you = m.you;
      step();
    },
    tradeOffer: (m) => m.from !== p.you && setTimeout(() => p.t.answer(m.tradeId, false), 20),
    error: () => {
      if (!p.hold && p.state && p.acted === p.state.seq && p.passed !== p.state.seq && p.state.phase === "main") {
        p.passed = p.state.seq;
        p.t.act({ type: "endTurn" });
      }
    },
  });
  p.go = (on) => {
    p.hold = !on;
    step();
  };
  return p;
}

// What a tab has: its wire, its queue's moments and lines, its frames, from index marks on.
const grab = (t) => t.page.evaluate(() => ({ cuts: window.__cuts, wire: window.__wire, adds: window.__adds, shown: window.__shownLog, rec: window.__rec }));
const idle = (t) => t.page.evaluate(() => !window.__botQueue?.view().shown && !window.__botQueue?.view().waiting.length);

// The targets a host event's line points at (bot-moments.ts eventLine).
const targetsOf = (e) =>
  e.kind === "path" ? [e.edgeId] : e.kind === "outpost" || e.kind === "stronghold" ? [e.vertexId] : e.kind === "pathFortune" ? e.edgeIds : e.kind === "wayfarer" || e.kind === "wayfarerFortune" ? (e.hexId ? [e.hexId] : []) : [];
// One host commit, as the hook saw it applied, in the event kinds of section 4. Rolls, ends of turn and trades make none.
const KIND = { setupRoad: "path", buildPath: "path", setupSettle: "outpost", buildOutpost: "outpost", buildStronghold: "stronghold", buyCard: "fortune", playRoad: "pathFortune", moveRobber: "wayfarer", playKnight: "wayfarerFortune", playPlenty: "plenty", playMonopoly: "monopoly", discard: "discard", bankTrade: "bankTrade" };
const hostEvents = (bot, tag) =>
  applied.filter((a) => a.run === tag && a.actor === bot && KIND[a.type]).map((a) => `${a.seq}:${KIND[a.type]}:${a.edgeId ?? a.vertexId ?? (a.type === "moveRobber" ? a.hexId : "")}`);
const wireCommit = (e) => `${e.seq}:${e.kind}:${e.edgeId ?? e.vertexId ?? (e.kind === "wayfarer" ? e.hexId : "")}`;

// Exactly the keys section 4 allows for the event's kind, with only plain public values under them.
function badEvent(e, bot) {
  const keys = EVENT_KEYS[e.kind];
  if (!keys) return "unknown kind";
  if (JSON.stringify(Object.keys(e).sort()) !== JSON.stringify([...keys].sort())) return "keys";
  if (e.kind !== "robbery" && e.actorId !== bot) return "a bot event by a seat that is not a bot";
  for (const [k, v] of Object.entries(e)) {
    if (k === "gains" || (e.kind === "ask" && (k === "give" || k === "want"))) {
      if (!v || typeof v !== "object" || !Object.values(v).every((n) => Number.isSafeInteger(n) && n > 0)) return k;
    } else if (k === "edgeIds") {
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) return k;
    } else if (!(v === null || ["string", "number"].includes(typeof v))) return k;
  }
  return null;
}

// The checks of part 1 for one tab, from the marks on.
function tabChecks(name, got, bot, host) {
  const states = got.wire.filter((w) => !w.welcome);
  const events = states.flatMap((w) => w.feed?.events ?? []);
  const bad = events.map((e) => [e, badEvent(e, bot)]).filter(([, b]) => b);
  check(states.length >= 10 && states.every((w) => w.feed), `${name}: every state carries the feed (${states.length} states)`);
  check(bad.length === 0, `${name}: every event carries exactly its kind's public keys, and every bot event is the bot's (${events.length} events)`, bad.slice(0, 3));
  const commits = events.filter((e) => e.kind !== "ask" && e.kind !== "robbery").map(wireCommit);
  check(JSON.stringify(commits) === JSON.stringify(host), `${name}: the bot's events are the host's applied bot commits, in the host's order (${host.length})`, { host: host.slice(0, 12), wire: commits.slice(0, 12) });
  const lines = events.filter((e) => e.kind !== "robbery");
  const want = lines.map((e) => `${e.kind}:${targetsOf(e).join("+")}`);
  const adds = got.adds.map((m) => `${m.kind}:${m.targets.join("+")}`);
  check(got.adds.every((m) => m.source === "host-event") && JSON.stringify(adds) === JSON.stringify(want),
    `${name}: the queue gets one host-event line per event, in host order, and no fallback summary (${adds.length} lines)`, { want: want.slice(0, 10), adds: adds.slice(0, 10), sources: [...new Set(got.adds.map((m) => m.source))] });
  // On screen: lines in the queue's order, the words it was given, and every line the queue ran its full time was seen.
  const index = new Map(got.adds.map((m, i) => [m.id, i]));
  const at = (id) => index.get(id.replace(/\+$/, ""));
  const seen = got.rec.lines.map((l) => at(l.id));
  check(seen.length > 0 && seen.every((i, k) => i !== undefined && (k === 0 || i > seen[k - 1])), `${name}: the lines on screen come in host order (${seen.length} on screen)`, got.rec.lines.slice(0, 8).map((l) => [l.id, l.text]));
  const words = got.rec.lines.filter((l) => !l.id.endsWith("+") && !l.text.endsWith(got.adds[at(l.id)].text));
  check(words.length === 0, `${name}: each line on screen reads as its event`, words.slice(0, 3));
  const full = got.shown.filter((s) => s.end !== null && s.end - s.at >= LINE_MS - 50).map((s) => s.id);
  const missed = full.filter((id) => !got.rec.lines.some((l) => l.id === id));
  check(full.length > 0 && missed.length === 0, `${name}: every line the queue ran its full ${LINE_MS} ms was on screen (${full.length})`, missed);
  // #721's accepted interruption policy: a roll, a gain, the person's turn or setup prompt takes the centre at once, and the
  // line up then ends early and counts as shown. Every line the queue put up either ran its full time or was cut that way.
  const short = got.shown.filter((s) => s.end !== null && s.end - s.at < LINE_MS - 50).map((s) => s.id);
  check(short.every((id) => got.cuts.includes(id)), `${name}: every line ended early was cut by the centre (#721), ${short.length} of ${got.shown.length}: ${short.join(" ")}`, short.filter((id) => !got.cuts.includes(id)));
  const targeted = got.rec.lines.filter((l) => l.targets.length);
  check(targeted.length > 0 && targeted.every((l) => l.cued > 0) && got.rec.bad.length === 0 && got.rec.stray.length === 0 && got.rec.many === 0,
    `${name}: one line at a time, each line's board cue is exactly its targets in every frame, and no cue without a line (${targeted.length} cued lines)`, { uncued: targeted.filter((l) => !l.cued).slice(0, 3), bad: got.rec.bad.slice(0, 3), stray: got.rec.stray.slice(0, 3), many: got.rec.many });
  return { events, adds: got.adds.map((m) => [m.kind, m.text, m.targets]) };
}

const ember = await tab("Ember", { width: 1280, height: 720 });
const watcher = await tab("Watcher", { width: 390, height: 844, touch: true }, SHOTS ? 2 : 1);
let pine;
try {
  // --- The table: Ember hosts, adds the bot, then Pine joins, so the seats run Ember, the bot, Pine.
  await store(ember, () => window.__emberisle.getState().hostTable());
  const code = await until(() => store(ember, () => window.__emberisle.getState().code), "a table code");
  await store(ember, () => window.__emberisle.getState().addBot());
  await until(() => store(ember, () => window.__emberisle.getState().seats.length === 2), "the bot seat");
  pine = nodeSeat("Pine");
  pine.t.join(code, { name: "Pine" });
  await until(() => pine.code, "Pine's welcome");
  pine.t.ready(true);
  await until(() => store(ember, () => window.__emberisle.getState().seats.length === 3), "three seats");
  await store(ember, () => {
    const s = window.__emberisle.getState();
    s.setReady(true);
    s.startTable();
  });
  await until(async () => (await store(ember, () => !!window.__emberisle.getState().state)) && pine.state, "the start");
  const seats = await store(ember, () => window.__emberisle.getState().state.players.map((p) => ({ id: p.id, kind: p.kind, name: p.name })));
  const bot = seats.find((p) => p.kind === "bot").id;
  const emberId = await store(ember, () => window.__emberisle.getState().localId);
  check(seats.length === 3 && seats.filter((p) => p.kind === "bot").length === 1 && seats[0].id === emberId && seats[2].name === "Pine",
    "the table: Ember, one bot seat and Pine", seats);
  // The watcher joins before anyone has rolled off, so every bot event comes after both baselines.
  await store(watcher, (c) => window.__emberisle.getState().watchTable(c), code);
  await until(() => store(watcher, () => window.__emberisle.getState().spectator && !!window.__emberisle.getState().state), "the watcher on the board");
  await still(watcher);

  // --- 1. A real game: setup, then on until the bot has made two main-phase moves, held at Ember's next main phase.
  await store(ember, driver);
  pine.go(true);
  const botMain = () => applied.filter((a) => a.run === 1 && a.actor === bot && KIND[a.type] && !a.type.startsWith("setup")).length;
  await until(async () => {
    if (botMain() >= 2 || (pine.state?.turn ?? 0) >= 14) await store(ember, () => (window.__drive.holdMain = true));
    const st = await store(ember, () => window.__drive.holdMain && window.__emberisle.getState().state);
    if (!st || st.phase !== "main" || st.current !== emberId) return false;
    // A move sent just before the hold may still land: the table counts as held once it stays put for a second.
    await sleep(1000);
    return (await store(ember, () => window.__emberisle.getState().state.seq)) === st.seq;
  }, "the bot's main-phase moves, then Ember's main phase", 600_000);
  pine.go(false);
  await store(ember, () => (window.__drive.off = true));
  const seq1 = await store(ember, () => window.__emberisle.getState().state.seq);
  await until(async () => (await store(watcher, () => window.__emberisle.getState().state.seq)) === seq1 && (await idle(ember)) && (await idle(watcher)), "both queues done");
  await sleep(500);
  const host1 = hostEvents(bot, 1);
  console.log(`part 1: ${host1.length} bot commits on the host up to seq ${seq1}: ${host1.join(" ")}`);
  check(host1.length >= 6 && botMain() >= 1, "control: the bot made setup and main-phase moves", { all: host1.length, main: botMain() });
  const e1 = tabChecks("seat", await grab(ember), bot, host1);
  const w1 = tabChecks("watcher", await grab(watcher), bot, host1);
  check(JSON.stringify(w1.events) === JSON.stringify(e1.events), `the watcher's events equal the seat's (${e1.events.length})`);
  check(JSON.stringify(w1.adds) === JSON.stringify(e1.adds), `the watcher's lines equal the seat's (${e1.adds.length})`);

  // --- 2. The two-path order case. The saved room, at Ember's main phase, with the bot holding two paths' goods and seated
  // next, so the turn passes Ember, the bot, then Pine: Ember's own turn never takes the centre (#721) in the push that brings
  // the lines. A and B are two paths the bot can lay in either order after its roll.
  stopping = true;
  await stopHost();
  const file = path.join(ROOMS_DIR, `${code}.json`);
  const room = JSON.parse(readFileSync(file, "utf8"));
  const g0 = room.game;
  const botState = g0.players.find((p) => p.id === bot);
  for (const r of ["timber", "clay"]) {
    const add = Math.max(0, 2 - botState.resources[r]);
    botState.resources[r] += add;
    g0.bank[r] -= add;
  }
  const at = (id) => g0.players.findIndex((p) => p.id === id);
  if (at(bot) !== (at(emberId) + 1) % 3) {
    const pineAt = g0.players.findIndex((p) => p.id !== bot && p.id !== emberId);
    [g0.players[at(bot)], g0.players[pineAt]] = [g0.players[pineAt], g0.players[at(bot)]];
  }
  const fixture = g0;
  const nextId = g0.players[(at(bot) + 1) % 3].id;
  const ended = applyAction(fixture, emberId, { type: "endTurn" });
  if (ended.error || ended.state.current !== bot) throw new Error(`the fixture: ${ended.error ?? "the bot is not next"}`);
  // The bot's roll, forced on the host (rolls use crypto): no 7, and no goods for Ember, whose gain would take the centre
  // (#721) in the very push that brings the lines.
  const hand = (st) => Object.values(st.players.find((p) => p.id === emberId).resources).reduce((a, b) => a + b, 0);
  let dice = null;
  let A, B;
  for (let k = 0; k < 500 && !dice; k++) {
    const rolled = applyAction(ended.state, bot, { type: "roll" });
    if (rolled.error || rolled.state.phase !== "main" || hand(rolled.state) !== hand(ended.state)) continue;
    const s = rolled.state;
    const pair = legalRoads(s, bot, false).flatMap((a) => legalRoads(s, bot, false).map((b) => [a, b])).find(([a, b]) => a !== b && legalRoads(applyAction(s, bot, { type: "buildPath", edgeId: a }).state, bot, false).includes(b) && legalRoads(applyAction(s, bot, { type: "buildPath", edgeId: b }).state, bot, false).includes(a));
    if (pair) [dice, [A, B]] = [s.dice, pair];
  }
  if (!dice) throw new Error("no fixture with two paths the bot can lay in either order");
  console.log(`part 2: from seq ${fixture.seq}, the bot ${bot} rolls ${dice.join(" and ")} and can lay A=${A} and B=${B} in either order`);
  const histories = {};
  for (const order of ["AB", "BA"]) {
    const [x, y] = order === "AB" ? [A, B] : [B, A];
    // The turn clock starts afresh, far past this run's length.
    const seatsNow = room.seats.map((s) => (s.pid === emberId ? { ...s, turnDeadline: Date.now() + 600_000, turnStartedAt: Date.now() } : s));
    writeFileSync(file, JSON.stringify({ ...room, seats: seatsNow, game: fixture, savedAt: Date.now() }));
    const welcomes = [await store(ember, () => window.__wire.filter((w) => w.welcome).length), pine.welcomes];
    await startHost({ FORCE_PATHS: [bot, x, y].join(";"), FORCE_DICE: dice.join(",") });
    const tag = run;
    // Ember's and Pine's seats reconnect by themselves; the dropped watcher watches again. All are baselines at the fixture.
    await until(() => store(ember, ([q, n]) => window.__wire.filter((w) => w.welcome).length > n && window.__wire.at(-1)?.seq === q && window.__emberisle.getState().state?.seq === q, [fixture.seq, welcomes[0]]), `${order}: Ember back at the table`);
    await until(() => pine.welcomes > welcomes[1] && pine.state?.seq === fixture.seq, `${order}: Pine back at the table`);
    await store(watcher, (c) => window.__emberisle.getState().watchTable(c), code);
    await until(() => store(watcher, (q) => window.__emberisle.getState().spectator && window.__emberisle.getState().state?.seq === q, fixture.seq), `${order}: the watcher back on the board`);
    await still(watcher);
    stopping = false;
    const marks = await Promise.all([ember, watcher].map((t) => store(t, () => [window.__adds.length, window.__rec.lines.length, window.__wire.length])));
    await store(ember, () => window.__emberisle.getState().dispatch({ type: "endTurn" }));
    if (SHOTS && order === "AB") {
      const up = await watcher.page.waitForSelector('[data-testid="bot-moment"]', { timeout: 8000 }).then(() => true, () => false);
      const file = `${SHOTS}/watcher-two-path-390x844.png`;
      await watcher.page.screenshot({ path: file });
      console.log(`shot: ${file} (${up ? "a bot line is up" : "no bot line within 8 s"})`);
    }
    for (const t of [ember, watcher]) await until(() => store(t, (p) => window.__emberisle.getState().state.current === p, nextId), `${order}: ${t.name} sees the turn pass the bot`);
    await until(async () => (await idle(ember)) && (await idle(watcher)), `${order}: both queues done`);
    await sleep(500);
    const host2 = applied.filter((a) => a.run === tag && a.actor === bot && KIND[a.type]).map((a) => [a.type, a.edgeId]);
    check(JSON.stringify(host2) === JSON.stringify([["buildPath", x], ["buildPath", y]]), `${order}: the host applied the bot's paths ${order === "AB" ? "A then B" : "B then A"}`, host2);
    const out = [];
    for (const [i, t] of [ember, watcher].entries()) {
      const [adds, lines, wire] = marks[i];
      const got = await grab(t);
      const paths = got.adds.slice(adds).filter((m) => m.kind === "path").map((m) => [m.source, m.text, m.targets]);
      const name = got.adds[adds]?.text.split(" ")[0] ?? "?";
      check(JSON.stringify(paths) === JSON.stringify([["host-event", `${name} lays a path`, [x]], ["host-event", `${name} lays a path`, [y]]]), `${order}: ${t.name}'s queue gets ${order === "AB" ? "A's line, then B's" : "B's line, then A's"}`, paths);
      const shown = got.rec.lines.slice(lines).filter((l) => / lays a path$/.test(l.text)).map((l) => [l.targets, l.cued > 0]);
      check(JSON.stringify(shown) === JSON.stringify([[[x], true], [[y], true]]), `${order}: ${t.name}'s screen shows ${order === "AB" ? "A then B" : "B then A"}, each with its cue`, shown);
      const bad = got.rec.bad.length + got.rec.stray.length;
      check(bad === 0, `${order}: ${t.name}: every frame's cue matches its line`, { bad: got.rec.bad.slice(-3), stray: got.rec.stray.slice(-3) });
      const ev = got.wire.slice(wire).flatMap((w) => w.feed?.events ?? []).filter((e) => e.kind === "path").map((e) => e.edgeId);
      out.push(ev);
    }
    check(JSON.stringify(out[0]) === JSON.stringify([x, y]) && JSON.stringify(out[1]) === JSON.stringify([x, y]), `${order}: the seat and the watcher get the same path events, ${order}`, out);
    histories[order] = await store(ember, () => {
      const st = window.__emberisle.getState().state;
      return { seq: st.seq, edges: st.edges, vertices: st.vertices, players: st.players, log: st.log.map((l) => (typeof l === "string" ? l : l.text)) };
    });
    // The next run's host starts from the same saved room.
    stopping = true;
    await stopHost();
  }
  const differ = Object.keys(histories.AB).filter((k) => JSON.stringify(histories.AB[k]) !== JSON.stringify(histories.BA[k]));
  check(differ.length === 0, `the two histories end in the same board, hands, seq and log (seq ${histories.AB.seq})`, differ);
  stopping = false;
  check(errors.length === 0, "zero console errors", errors.slice(0, 5));
} catch (e) {
  console.error(e);
  failures++;
} finally {
  pine?.t.close();
  await browser.close();
  await vite.close();
  if (host) await stopHost();
}
console.log(failures ? `bot-feed-online-prove: ${failures} FAILED` : "bot-feed-online-prove: all checks pass");
process.exit(failures ? 1 : 0);
