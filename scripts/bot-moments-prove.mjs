// #723 (#608): bot moments end to end in a real practice game against three bots. docs/design/bot-action-moments.md, "Decorative
// targets" and "One sound owner and lifecycle". The person's seat is played through the store; the bots play themselves.
//   1. A full round (setup, then a roll and a bot round) at 1280x720, 390x844 and 844x390: lines show one at a time, in the
//      order the moves were made, never two at once.
//   2. Synchronized cues: in every sampled frame with a bot line up, the board's cue (bot-cues.ts) names exactly that line's
//      targets, epoch and seat colour, ends at the line's 1250 ms deadline and draws all three bands for each target; with no
//      line up, no cue is drawn. A line with no targets (a fortune, an overflow line) has no cue.
//   3. Sound counts: the line adds no sound. Through setup, each outpost and path plays its clip once, as it lands.
//   4. Overflow: past six lines a bot's moves fold into "made N more moves", which shows after its six, with no cue.
//   5. Lifecycle: a hide, the end of the game and leaving to the title each clear the line and its cue at once. After a hide,
//      a leave and a new practice game, the new game's lines are cued again (a later feed's epoch is never refused).
//   6. Reduced motion: the cue is steady (the light rim, the part that pulses with motion, at opacity 1) for the line's time.
//   7. Placement: no line's box meets its targets' boxes on screen; at 440x956 a line whose target sits where the line would
//      goes 12 px above it (or below), inside the island's hole and the viewport; at 667x375 (insets 0, 44, 21, 44), where neither
//      side fits, the line stays at its centre spot, inside the viewport and the safe rect.
// Zero console errors. Run: npm run bot-moments-prove (SHOTS=<dir> writes 2x screenshots of a cued line).
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 30_000;
const PORT = Number(process.env.VITE_PORT) || 8723;
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// Vite-only hook, never in a build: the queue, as bot-moment-centre-prove reads it.
const hook = {
  name: "bot-moments-proof-hook",
  enforce: "pre",
  transform(source, id) {
    if (!id.split("?")[0].endsWith("/src/components/game/BotMoment.tsx")) return;
    const anchor = "const queue = useMemo(() => createBotMomentQueue(setView), []);";
    if (source.split(anchor).length !== 2) throw new Error("BotMoment proof anchor changed");
    // __botFreeze (SHOTS only) keeps the line on screen once its time is up, for a screenshot.
    const frozen = "const queue = useMemo(() => createBotMomentQueue((v) => { if (!window.__botFreeze) setView(v); }), []);";
    return { code: source.replace(anchor, `${frozen}\n        window.__botQueue = queue;`), map: null };
  },
};
const vite = await createServer({ plugins: [hook], server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: !!SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

const errors = [];
let failures = 0;
function check(ok, label, data) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) failures++;
}

// Installed before the app: every frame samples the line on the page, the queue's line and the board's cue; every clip that
// plays is logged (HTMLMediaElement.play is stubbed, as sounds-prove does). A frame between the queue's switch and React's
// commit (the page still shows the old line) is skipped: the cue changes in that same commit.
function recorder() {
  const r = (window.__rec = { frames: 0, lines: [], bad: [], stray: [], many: 0, opacity: [], plays: [], covers: [] });
  HTMLMediaElement.prototype.play = function () {
    r.plays.push({ file: new URL(this.src).pathname.replace("/audio/", "").replace(/\.\w+$/, ""), t: performance.now() });
    return Promise.resolve();
  };
  const frame = () => {
    r.frames++;
    const all = document.querySelectorAll('[data-testid="bot-moment"]');
    if (all.length > 1) r.many++;
    const dom = all[0]?.dataset.line ?? null;
    const shown = window.__botQueue?.view().shown ?? null;
    const cues = window.__isle?.cues;
    const req = cues?.req ?? null;
    const drawn = cues?.group.children.length ?? 0;
    const now = performance.now();
    if (dom && shown?.line.id === dom) {
      const { line, at } = shown;
      const st = window.__emberisle.getState().state;
      const color = st?.players.find((p) => p.id === line.actor)?.color;
      let l = r.lines.at(-1);
      if (l?.id !== dom) r.lines.push((l = { id: dom, epoch: line.epoch, text: all[0].textContent, targets: line.targets, at, frames: 0, cued: 0 }));
      l.frames++;
      // In its first frames, while the board holds still under it: the line's box against its targets' boxes.
      if (l.frames <= 3 && line.targets.length) {
        const b = all[0].getBoundingClientRect();
        const meets = window.__isle.cueBoxes(line.targets).filter((t) => t.left < b.right && t.right > b.left && t.top < b.bottom && t.bottom > b.top);
        if (meets.length && !r.covers.some((c) => c.id === dom)) r.covers.push({ id: dom, text: l.text, line: [b.left, b.top, b.right, b.bottom].map(Math.round), target: meets.map((t) => [t.left, t.top, t.right, t.bottom].map(Math.round)), stage: all[0].dataset.stage });
      }
      const live = now < at + 1250;
      if (line.targets.length) {
        const ok = req && req.epoch === line.epoch && req.until === at + 1250 && req.color === color && JSON.stringify(req.targets) === JSON.stringify(line.targets) && drawn === 3 * line.targets.length;
        if (ok) l.cued++;
        // Past its deadline the cue is gone from the next board step, while the queue's timer may still be on its way.
        else if (live || req) r.bad.push({ id: dom, text: l.text, req: req && { epoch: req.epoch, targets: req.targets, until: req.until - at }, drawn, color });
      } else if (req || drawn) r.bad.push({ id: dom, text: l.text, untargeted: true, drawn });
      if (req) r.opacity.push(cues.mats[1].opacity);
    } else if (!dom && (req || drawn)) r.stray.push({ dom, shown: shown?.line.id ?? null, drawn, targets: req?.targets });
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

async function open(view, { reduced = false, scale = 1 } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    hasTouch: !!view.touch,
    isMobile: !!view.touch,
    deviceScaleFactor: scale,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  const page = await ctx.newPage();
  const tag = `${view.width}x${view.height}${reduced ? " reduced" : ""}`;
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
  if (view.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: view.insets });
  await page.addInitScript(recorder);
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.keyboard.press("Shift"); // the gesture that unlocks sound
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle?.getState().state, null, { timeout: STEP_MS });
  return { ctx, page, tag };
}

// Plays the person's seat through the store until `until` holds: roll-off, the first legal setup marks, a roll, End turn,
// the AI's own pick for a wayfarer or a discard, No to any ask.
// #2830: in setup the person picks only once every piece on the board has knocked. play() (src/lib/sound.ts) makes one sound
// of a clip asked for twice within 150 ms, and on a stalled runner two knock timers, picks 120 ms apart, fire together. After
// 50 passes (6 s or more) it picks anyway, so a knock that never comes fails the counts below instead of hanging here.
async function playUntil(page, until) {
  const ok = await page.evaluate(async ({ until }) => {
    const { chooseBotAction } = await import("/src/lib/game/ai.ts");
    const done = new Function("s", `return (${until})(s)`);
    const g = window.__emberisle;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let held = 0;
    const knocked = (st) => {
      const heard = (f) => window.__rec.plays.filter((p) => p.file === f).length;
      return heard("drop_003") >= st.vertices.filter((v) => v.building).length && heard("drop_002") >= st.edges.filter((e) => e.path).length;
    };
    for (let i = 0; i < 1500; i++) {
      const s = g.getState();
      if (s.state && done(s)) return true;
      const st = s.state;
      if (s.offer && s.offer.from !== s.localId) s.answerTrade(false);
      if (st && (st.current === s.localId || (st.discardNeeded?.[s.localId] ?? 0) > 0)) {
        if (st.phase === "rollOff" || st.phase === "roll") s.dispatch({ type: "roll" });
        else if (st.phase.startsWith("setup")) {
          if (!knocked(st) && held++ < 50) {
            await sleep(120);
            continue;
          }
          held = 0;
          // No fixed wait: a seat with nothing to pick yet has no highlights, and the next pass (120 ms poll) looks again.
          const h = g.getState().highlights();
          if (h.vertices.length) g.getState().pickVertex(h.vertices[0]);
          else if (h.edges.length) g.getState().pickEdge(h.edges[0]);
        } else if (st.phase === "main") s.dispatch({ type: "endTurn" });
        else {
          const a = chooseBotAction(st, s.localId);
          if (a) s.dispatch(a, s.localId);
        }
      }
      await sleep(120);
    }
    return false;
  }, { until: until.toString() });
  if (!ok) throw new Error(`stuck before ${until}`);
}

// Plays on until a bot line with targets is on screen, then waits up to two frames for its cue; returns the line's id.
async function cuedLine(page) {
  for (let i = 0; i < 8; i++) {
    await playUntil(page, () => !!window.__botQueue?.view().shown?.line.targets.length && !!document.querySelector('[data-testid="bot-moment"]'));
    const id = await page.evaluate(async () => {
      for (let f = 0; f < 3; f++) {
        const id = window.__botQueue.view().shown?.line.id;
        if (!id || !window.__botQueue.view().shown.line.targets.length) return null;
        if (window.__isle.cues.req) return id;
        await new Promise(requestAnimationFrame);
      }
      return "uncued";
    });
    if (id === "uncued") throw new Error("a bot line with targets is up and has no cue");
    if (id) return id;
  }
  throw new Error("no cued bot line");
}
const rec = (page) => page.evaluate(() => window.__rec);
const gone = (page) =>
  page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    return { line: document.querySelectorAll('[data-testid="bot-moment"]').length, req: !!window.__isle.cues.req, drawn: window.__isle.cues.group.children.length };
  });
const clean = (g) => g.line === 0 && !g.req && g.drawn === 0;

const LINE = /^(\S+) (lays a path|builds an outpost|raises a stronghold|buys a fortune|places \d+ paths?|moves the wayfarer|plays |discards |trades |offers |made \d+ more moves?)/;

function lines(tag, r) {
  const ids = r.lines.map((l) => l.id.split("-").map((x) => parseInt(x, 10)));
  check(r.lines.length >= 6, `${tag}: bot lines show through setup and a round`, r.lines.length);
  check(r.lines.every((l) => LINE.test(l.text)), `${tag}: every line is a bot's public move`, [...new Set(r.lines.map((l) => l.text.replace(/^\S+ /, "")))]);
  check(r.many === 0, `${tag}: one bot line on the page at a time`, r.many);
  check(ids.every(([e, n], i) => i === 0 || e > ids[i - 1][0] || n > ids[i - 1][1]) && r.lines.every((l, i) => i === 0 || l.at >= r.lines[i - 1].at + 1),
    `${tag}: lines show in the order the moves were made`, r.lines.map((l) => l.id));
  const targeted = r.lines.filter((l) => l.targets.length);
  check(targeted.length >= 4 && targeted.every((l) => l.cued > 0), `${tag}: every line with targets has its cue drawn (${targeted.length} lines)`,
    targeted.filter((l) => !l.cued).map((l) => [l.id, l.text, l.targets]));
  check(r.bad.length === 0, `${tag}: in every frame a line is up, its cue is exactly its targets, epoch, seat colour and deadline, or none for a line with no targets`, r.bad.slice(0, 4));
  check(r.stray.length === 0, `${tag}: no cue is drawn in any frame without its line`, r.stray.slice(0, 4));
  check(r.covers.length === 0, `${tag}: no line's box meets its targets' boxes on screen`, r.covers.slice(0, 4));
}

async function full(view, more) {
  const { ctx, page, tag } = await open(view);
  try {
    // #2299: the setup window closes by state, not by time. The bots' first round can lay paths too (a path fortune lays two
    // in one move, one knock), so the board is counted at the move that ends setup, and only knocks heard before the next
    // piece lands count. Each setup knock plays at most 320 ms after its move; a bot's next build is two 700 ms steps away.
    await page.evaluate(() => {
      const g = window.__emberisle;
      const board = (st) => ({ outposts: st.vertices.filter((v) => v.building).length, paths: st.edges.filter((e) => e.path).length });
      const sig = (st) => JSON.stringify([st.vertices.map((v) => v.building?.kind ?? ""), st.edges.map((e) => e.path ?? "")]);
      const off = g.subscribe((s, was) => {
        const st = s.state, prev = was.state;
        if (!st || !prev) return;
        const end = window.__setupEnd;
        if (!end && prev.phase.startsWith("setup") && !st.phase.startsWith("setup")) window.__setupEnd = { t: performance.now(), seats: st.players.length, ...board(st), sig: sig(st) };
        else if (end && sig(st) !== end.sig) (end.next = performance.now()), off();
      });
    });
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 2);
    // Every setup piece has landed and knocked before the first roll: wait for the knocks themselves (state, 10 s ceiling), then
    // 320 ms (the longest fall) so an extra knock would show in the exact counts below. That 320 ms is a negative wait.
    await page.waitForFunction(() => {
      const end = window.__setupEnd;
      if (!end) return false;
      const heard = (f) => window.__rec.plays.filter((p) => p.t < (end.next ?? Infinity) && p.file === f).length;
      return heard("drop_003") >= end.outposts && heard("drop_002") >= end.paths;
    }, null, { timeout: 10_000 });
    await page.waitForTimeout(320);
    const setup = await page.evaluate(() => {
      const end = window.__setupEnd;
      return end && { ...end, sig: undefined, plays: window.__rec.plays.filter((p) => p.t < (end.next ?? Infinity)).map((p) => p.file) };
    });
    check(!!setup && setup.outposts === 2 * setup.seats && setup.paths === 2 * setup.seats,
      `${tag}: setup ends with two outposts and two paths per seat`, setup && { seats: setup.seats, outposts: setup.outposts, paths: setup.paths });
    const heard = (f) => setup.plays.filter((p) => p === f).length;
    check(heard("drop_003") === setup.outposts && heard("drop_002") === setup.paths,
      `${tag}: through setup each outpost and path knocks once, the line adds none (${setup.outposts} outposts, ${setup.paths} paths)`, setup.plays);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    await playUntil(page, (s) => s.state.phase === "main" && s.state.current === s.localId);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "endTurn" }));
    await playUntil(page, (s) => s.state.current === s.localId && s.state.turn >= 3);
    // The lines the checks count are recorded, every line with targets has had its cue, and no line is up, so the next step
    // starts from a board at rest, as the old 1.5 s wait left it (state, 10 s ceiling).
    await page.waitForFunction(() => {
      const ls = window.__rec.lines, t = ls.filter((l) => l.targets.length);
      return ls.length >= 6 && t.length >= 4 && t.every((l) => l.cued > 0) && !window.__botQueue.view().shown;
    }, null, { timeout: 10_000 });
    lines(tag, await rec(page));
    if (more) await more(page, tag);
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

// At 1280x720: overflow, hide, the end of the game, a leave and a new game.
async function lifecycle(page, tag) {
  // Overflow: the bots wait, and seven moves by one bot reach the queue at once, all with a real path as target.
  await cuedLine(page);
  const over = await page.evaluate(async () => {
    const g = window.__emberisle;
    const run = g.getState().runBots;
    g.setState({ runBots: () => {} });
    const q = window.__botQueue;
    while (q.view().shown || q.view().waiting.length) await new Promise((r) => setTimeout(r, 50));
    const st = g.getState().state;
    const bot = st.players.find((p) => p.kind === "bot");
    const edge = st.edges.find((e) => e.path === bot.id).id;
    const epoch = window.__rec.lines.at(-1).epoch;
    window.__rec.lines = [];
    for (let i = 1; i <= 7; i++) q.add({ id: `${epoch}-${900 + i}`, epoch, actor: bot.id, at: performance.now(), source: "practice-action", kind: "path", text: `${bot.name.replace(/ \(bot\)$/i, "")} lays a path`, targets: [edge], ordered: true });
    while (q.view().shown || q.view().waiting.length) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 200));
    g.setState({ runBots: run });
    run();
    return window.__rec.lines.map((l) => ({ text: l.text, targets: l.targets.length, cued: l.cued, frames: l.frames }));
  });
  check(over.length === 7 && over.slice(0, 6).every((l) => l.targets === 1 && l.cued > 0) && /made 1 more move$/.test(over[6].text) && over[6].targets === 0,
    `${tag}: six cued lines, then one overflow line with no cue`, over);
  let r = await rec(page);
  check(r.bad.length === 0 && r.stray.length === 0, `${tag}: overflow: every frame's cue matches its line`, { bad: r.bad.slice(0, 3), stray: r.stray.slice(0, 3) });

  // A hide clears the line and its cue at once; the next line is a new epoch, cued.
  const hid = await cuedLine(page);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const afterHide = await gone(page);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  check(clean(afterHide), `${tag}: a hide clears the line and its cue by the next frame`, { hid, ...afterHide });
  const next = await cuedLine(page);
  check(Number(next.split("-")[0]) > Number(hid.split("-")[0]), `${tag}: after the hide the next cued line is a new epoch`, [hid, next]);

  // The end of the game: the line and the cue go at once.
  await cuedLine(page);
  const won = await page.evaluate(async () => {
    const g = window.__emberisle;
    const run = g.getState().runBots;
    g.setState({ runBots: () => {} });
    const st = structuredClone(g.getState().state);
    st.phase = "over";
    st.winner = st.players.find((p) => p.kind === "bot").id;
    g.setState({ state: st });
    await new Promise(requestAnimationFrame);
    const out = { line: document.querySelectorAll('[data-testid="bot-moment"]').length, req: !!window.__isle.cues.req, drawn: window.__isle.cues.group.children.length };
    g.setState({ runBots: run });
    return out;
  });
  check(clean(won), `${tag}: the end of the game clears the line and its cue by the next frame`, won);

  // Leaving mid-line clears the cue; a new practice game's lines are cued again.
  await page.evaluate(() => window.__emberisle.getState().startAi());
  await page.waitForFunction(() => window.__emberisle.getState().state?.phase !== "over", null, { timeout: STEP_MS });
  const before = await cuedLine(page);
  await page.evaluate(() => window.__emberisle.getState().goTitle());
  const left = await gone(page);
  check(clean(left), `${tag}: leaving to the title clears the line and its cue by the next frame`, { before, ...left });
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state, null, { timeout: STEP_MS });
  const again = await cuedLine(page);
  const n = await page.evaluate(() => window.__isle.cues.group.children.length);
  check(n > 0 && Number(again.split("-")[0]) > Number(before.split("-")[0]), `${tag}: a new game after a hide and a leave cues its lines (a later epoch is not refused)`, { before, again, drawn: n });
  r = await rec(page);
  check(r.bad.length === 0 && r.stray.length === 0, `${tag}: through the lifecycle every frame's cue matches its line`, { bad: r.bad.slice(0, 3), stray: r.stray.slice(0, 3) });
}

// At 440x956: a line whose one target is the path nearest the line's own spot moves clear of it, 12 px above or below, and stays
// inside the island's hole and the viewport.
async function centre() {
  const { ctx, page, tag } = await open({ width: 440, height: 956, touch: true });
  try {
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 2);
    const got = await page.evaluate(async () => {
      const g = window.__emberisle, q = window.__botQueue;
      g.setState({ runBots: () => {} });
      while (q.view().shown || q.view().waiting.length) await new Promise((r) => setTimeout(r, 50));
      const st = g.getState().state, i = window.__isle;
      const bot = st.players.find((p) => p.kind === "bot");
      const epoch = window.__rec.lines.at(-1)?.epoch ?? 1;
      const name = bot.name.replace(/ \(bot\)$/i, "");
      // #2303: the same guards as stays(). The queue can drop a shown line inside a frame when a roll, turn, setup or gain moment
      // takes the centre, so a read counts only when the node is the line asked for (by its id), is connected, and two frames in
      // a row give the same non-empty box. Else the probe and line pair is retried, and each lost try is logged.
      const same = (x, y) => ["left", "top", "right", "bottom"].every((k) => Math.abs(x[k] - y[k]) < 0.5);
      const settle = async (id) => {
        let el;
        for (let f = 0; f < 120 && !(el = document.querySelector(`[data-testid="bot-moment"][data-line="${id}"]`)); f++) await new Promise(requestAnimationFrame);
        if (!el) return null;
        el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
        let prev = el.getBoundingClientRect();
        for (let f = 0; f < 30; f++) {
          await new Promise(requestAnimationFrame);
          if (!el.isConnected || el.dataset.line !== id || !el.parentElement) return null;
          const now = el.getBoundingClientRect();
          if (now.width > 0 && now.height > 0 && same(prev, now)) return { el, rect: now, hole: el.parentElement.getBoundingClientRect() };
          prev = now;
        }
        return null;
      };
      const drain = async () => { while (q.view().shown || q.view().waiting.length) await new Promise((r) => setTimeout(r, 50)); await new Promise(requestAnimationFrame); };
      const log = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        await drain();
        const probeId = `${epoch}-989-${attempt}`, lineId = `${epoch}-990-${attempt}`;
        // First a line with no target, to find where a line sits (the middle of its hole, clear of the HUD).
        q.add({ id: probeId, epoch, actor: bot.id, at: performance.now(), source: "practice-action", kind: "fortune", text: `${name} buys a fortune`, targets: [], ordered: true });
        const probe = await settle(probeId);
        if (!probe) { log.push(`${attempt}: probe lost`); continue; }
        const spot = probe.rect;
        const cx = (spot.left + spot.right) / 2, cy = (spot.top + spot.bottom) / 2;
        await drain();
        const edge = st.edges.map((e) => ({ e, p: i.screenOf(e.id) })).sort((a, b) => Math.hypot(a.p.x - cx, a.p.y - cy) - Math.hypot(b.p.x - cx, b.p.y - cy))[0];
        q.add({ id: lineId, epoch, actor: bot.id, at: performance.now(), source: "practice-action", kind: "path", text: `${name} lays a path`, targets: [edge.e.id], ordered: true });
        const shown = await settle(lineId);
        if (!shown) { log.push(`${attempt}: line lost`); continue; }
        const { el, hole: h } = shown, b = shown.rect, t = i.cueBoxes([edge.e.id])[0];
        const box = (r) => ({ left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) });
        if (!el.isConnected || el.dataset.line !== lineId) { log.push(`${attempt}: line dropped before the read`); continue; }
        return { line: box(b), hole: box(h), target: box(t), spot: box(spot), stage: el.dataset.stage, centreWouldMeet: t.top - 8 < spot.bottom && t.bottom + 8 > spot.top && t.left - 8 < spot.right && t.right + 8 > spot.left, vw: innerWidth, vh: innerHeight,
          gap: Math.max(t.top - b.bottom, b.top - t.bottom), cue: !!i.cues.req, ink: getComputedStyle(el).color, chip: getComputedStyle(el).backgroundColor, lost: log };
      }
      return { lost: log };
    });
    if (got?.lost?.length) console.log(`${tag}: centre() retried: ${got.lost.join("; ")}`);
    check(!!got && got.centreWouldMeet && got.cue, `${tag}: control: the line's centre spot would meet the target's box, and the cue is drawn`, got);
    if (!got?.line) return; // every try was lost: the control check above has failed, and the checks below have no read.
    const meets = got.target.left - 8 < got.line.right && got.target.right + 8 > got.line.left && got.target.top - 8 < got.line.bottom && got.target.bottom + 8 > got.line.top;
    check(!meets && got.gap >= 11 && ["above", "below"].includes(got.stage), `${tag}: the line moves clear of a centre target: no meeting within 8 px, ${got.gap} px apart (${got.stage})`, got);
    const lum = (css) => css.match(/[\d.]+/g).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, k) => n + v * [0.2126, 0.7152, 0.0722][k], 0);
    const text = (Math.max(lum(got.ink), lum(got.chip)) + 0.05) / (Math.min(lum(got.ink), lum(got.chip)) + 0.05);
    check(text >= 4.5, `${tag}: the line's text stands ${text.toFixed(1)}:1 against its chip (at least 4.5:1)`, { ink: got.ink, chip: got.chip });
    check(got.line.top >= got.hole.top - 0.5 && got.line.bottom <= got.hole.bottom + 0.5 && got.line.top >= 0 && got.line.bottom <= got.vh, `${tag}: the moved line stays inside the island's hole and the viewport`, got);
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

// At 667x375 (safe-area insets 0, 44, 21, 44): the hole is too short for a line 12 px above or below a centre target, so the
// line stays at its own spot over its cue (clearOf's last case).
async function stays(width, height) {
  const { ctx, page, tag } = await open({ width, height, touch: true, insets: { top: 0, right: 44, bottom: 21, left: 44 } });
  try {
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 2);
    const got = await page.evaluate(async () => {
      const g = window.__emberisle, q = window.__botQueue;
      g.setState({ runBots: () => {} });
      while (q.view().shown || q.view().waiting.length) await new Promise((r) => setTimeout(r, 50));
      const st = g.getState().state, i = window.__isle;
      const bot = st.players.find((p) => p.kind === "bot");
      const epoch = window.__rec.lines.at(-1)?.epoch ?? 1;
      const name = bot.name.replace(/ \(bot\)$/i, "");
      // The queue can drop a shown line inside a frame when a roll, turn, setup or gain moment takes the centre. So a read counts only
      // when the node is the line asked for, is connected, and two frames in a row give the same non-empty box. Else the pair is retried.
      const same = (x, y) => ["left", "top", "right", "bottom"].every((k) => Math.abs(x[k] - y[k]) < 0.5);
      const settle = async (id) => {
        let el;
        for (let f = 0; f < 120 && !(el = document.querySelector(`[data-testid="bot-moment"][data-line="${id}"]`)); f++) await new Promise(requestAnimationFrame);
        if (!el) return null;
        el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
        let prev = el.getBoundingClientRect();
        for (let f = 0; f < 30; f++) {
          await new Promise(requestAnimationFrame);
          if (!el.isConnected || el.dataset.line !== id || !el.parentElement) return null;
          const now = el.getBoundingClientRect();
          if (now.width > 0 && now.height > 0 && same(prev, now)) return { el, rect: now, hole: el.parentElement.getBoundingClientRect() };
          prev = now;
        }
        return null;
      };
      const drain = async () => { while (q.view().shown || q.view().waiting.length) await new Promise((r) => setTimeout(r, 50)); await new Promise(requestAnimationFrame); };
      const log = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        await drain();
        const probeId = `${epoch}-989-${attempt}`, lineId = `${epoch}-990-${attempt}`;
        q.add({ id: probeId, epoch, actor: bot.id, at: performance.now(), source: "practice-action", kind: "fortune", text: `${name} places 3 paths`, targets: [], ordered: true });
        const probe = await settle(probeId);
        if (!probe) { log.push(`${attempt}: probe lost`); continue; }
        const spot = probe.rect;
        const cx = (spot.left + spot.right) / 2, cy = (spot.top + spot.bottom) / 2;
        await drain();
        const edge = st.edges.map((e) => ({ e, p: i.screenOf(e.id) })).sort((a, b) => Math.hypot(a.p.x - cx, a.p.y - cy) - Math.hypot(b.p.x - cx, b.p.y - cy))[0];
        // One edge alone cannot shut both sides on a hole this tall, so the line has three targets, as "places 2 paths" can: the one
        // under its spot, the highest and the lowest edge on screen (the line goes 12 px past the topmost or the lowest).
        const inside = st.edges.map((e) => ({ id: e.id, r: i.cueBoxes([e.id])[0] })).filter((x) => x.r && x.r.top >= 0 && x.r.bottom <= innerHeight);
        const targets = [...new Set([edge.e.id, inside.reduce((m, x) => (x.r.top < m.r.top ? x : m)).id, inside.reduce((m, x) => (x.r.bottom > m.r.bottom ? x : m)).id])];
        q.add({ id: lineId, epoch, actor: bot.id, at: performance.now(), source: "practice-action", kind: "path", text: `${name} places 3 paths`, targets, ordered: true });
        const shown = await settle(lineId);
        if (!shown) { log.push(`${attempt}: line lost`); continue; }
        const { el, hole: h } = shown, b = shown.rect;
        const tb = i.cueBoxes(targets), t = { left: Math.min(...tb.map((r) => r.left)), right: Math.max(...tb.map((r) => r.right)), top: Math.min(...tb.map((r) => r.top)), bottom: Math.max(...tb.map((r) => r.bottom)) };
        const box = (r) => ({ left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) });
        // useStage's free test for a top: inside the hole and 8 px clear of the HUD that reaches across the line.
        const hud = [...document.querySelectorAll('header, [data-testid="seat-strip"], [data-hud-stack]')].map((n) => n.getBoundingClientRect()).filter((r) => r.height > 1 && r.left < b.right && r.right > b.left);
        const free = (top) => top >= h.top && top + b.height <= h.bottom && !hud.some((r) => r.top - 8 < top + b.height && r.bottom + 8 > top);
        const above = t.top - 12 - b.height, below = t.bottom + 12;
        if (!el.isConnected || el.dataset.line !== lineId) { log.push(`${attempt}: line dropped before the read`); continue; }
        return { line: box(b), hole: box(h), target: box(t), spot: box(spot), stage: el.dataset.stage, vw: innerWidth, vh: innerHeight, cue: !!i.cues.req,
          centreWouldMeet: tb.some((t) => t.top - 8 < spot.bottom && t.bottom + 8 > spot.top && t.left - 8 < spot.right && t.right + 8 > spot.left), targets: targets.length,
          above: { top: Math.round(above), free: free(above) }, below: { top: Math.round(below), free: free(below) }, hud: hud.map(box),
          safe: { left: 44, right: innerWidth - 44, top: 0, bottom: innerHeight - 21 }, dx: Math.max(Math.abs(b.left - spot.left), Math.abs(b.right - spot.right)), dy: Math.max(Math.abs(b.top - spot.top), Math.abs(b.bottom - spot.bottom)) };
      }
      return { lost: log };
    });
    check(!!got && got.centreWouldMeet && got.cue, `${tag}: control: the line's centre spot would meet a target's box, and the cue is drawn`, got);
    check(!got.above.free && !got.below.free, `${tag}: control: neither 12 px above (${got.above.top}) nor 12 px below (${got.below.top}) the targets fit inside the hole`, { above: got.above, below: got.below, hole: got.hole, hud: got.hud });
    check(!["above", "below"].includes(got.stage) && got.dx <= 1 && got.dy <= 1, `${tag}: with neither side free the line stays at its centre spot (${got.stage})`, { line: got.line, spot: got.spot, dx: got.dx, dy: got.dy });
    check(got.line.left >= 0 && got.line.right <= got.vw && got.line.top >= 0 && got.line.bottom <= got.vh && got.line.left >= got.safe.left && got.line.right <= got.safe.right && got.line.bottom <= got.safe.bottom, `${tag}: the line stays inside the viewport and the safe rect`, { line: got.line, safe: got.safe });
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

async function reduced() {
  const { ctx, page, tag } = await open({ width: 1280, height: 720 }, { reduced: true });
  try {
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 2);
    // Wait for a cued line and the sampled frames the checks read (state, 10 s ceiling).
    await page.waitForFunction(() => window.__rec.lines.some((l) => l.cued > 0) && window.__rec.opacity.length > 10, null, { timeout: 10_000 });
    const r = await rec(page);
    check(r.lines.some((l) => l.cued > 0) && r.bad.length === 0 && r.stray.length === 0, `${tag}: cues follow their lines`, { lines: r.lines.length, bad: r.bad.slice(0, 3) });
    check(r.opacity.length > 10 && r.opacity.every((o) => o === 1), `${tag}: the cue is steady (light rim opacity 1) in every sampled frame`, { frames: r.opacity.length, values: [...new Set(r.opacity)].slice(0, 5) });
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

// A cued line, held still at mid-hold for a 2x screenshot. Only for SHOTS; it changes nothing the checks read.
async function shot(view, name, who = "") {
  const { ctx, page, tag } = await open(view, { scale: 2 });
  try {
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 1);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    await playUntil(page, (s) => s.state.phase === "main" && s.state.current === s.localId);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "endTurn" }));
    let held = false;
    for (let i = 0; i < 8 && !held; i++) {
      await page.evaluate((who) => (window.__who = who), who);
      await playUntil(page, () => !!window.__botQueue?.view().shown?.line.targets.length && document.querySelector('[data-testid="bot-moment"]')?.textContent.startsWith(window.__who) && !document.querySelector('[data-testid="roll-moment"], [data-testid="turn-moment"]'));
      held = await page.evaluate((who) => {
        const el = document.querySelector('[data-testid="bot-moment"]');
        const line = window.__botQueue.view().shown?.line;
        if (!el || !line?.targets.length || !el.textContent.startsWith(who)) return false;
        window.__emberisle.setState({ runBots: () => {} });
        window.__botFreeze = true;
        el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
        // Hold the cue the line already has (none on a build without #723) for the screenshot's length.
        if (window.__isle.cues.req) window.__isle.cueTargets(line.epoch, line.actor, line.targets, performance.now() + 60_000);
        return true;
      }, who);
    }
    if (!held) throw new Error("no bot line with targets to hold");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/bot-moment-${name}.png` });
    console.log(`shot ${tag}: ${SHOTS}/bot-moment-${name}.png`);
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

try {
  if (SHOTS) {
    for (const [v, name, who] of [
      [{ width: 1280, height: 720 }, "1280x720"],
      [{ width: 390, height: 844, touch: true }, "390x844"],
      [{ width: 844, height: 390, touch: true }, "844x390"],
      [{ width: 440, height: 956, touch: true }, "440x956"],
      [{ width: 956, height: 440, touch: true }, "956x440", "Dune"],
    ]) await shot(v, name, who);
  } else {
    await full({ width: 1280, height: 720 }, lifecycle);
    await full({ width: 390, height: 844, touch: true });
    await full({ width: 844, height: 390, touch: true });
    await centre();
    await stays(667, 375);
    await reduced();
  }
  check(errors.length === 0, "zero console errors", errors.slice(0, 5));
} finally {
  await browser.close();
  await vite.close();
}
console.log(failures ? `bot-moments-prove: ${failures} FAILED` : "bot-moments-prove: all checks pass");
process.exit(failures ? 1 : 0);
