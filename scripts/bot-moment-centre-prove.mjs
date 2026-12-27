// #721 (#608): a bot's centre line (BotMoment.tsx) in a real practice game against three bots. docs/design/bot-action-moments.md,
// "Centre ownership and timing". The person's seat is played through the store; the bots play themselves.
//   1. Lines show: bots' setup and main moves each put up "<name> <does something>" with the bot's seat dot.
//   2. One owner: in no painted frame and no DOM change is a bot line up beside the roll moment or the turn stamp, and none is
//      up while the person has a setup prompt. Only one bot line is ever on the page. A gain on the person's hand (the
//      count rise that lights a card's +N) ends the line at once, and no line shows for the cue's 3000 ms.
//   3. Timing: a line lasts at most its 1250 ms, at least one runs its full 1250 ms, and none comes back once gone.
//   4. No double stamp, no second announcement: each line mounts once, it is aria-hidden, and it has no live region.
//   5. Focus and input: a line never moves focus; it takes no pointer events, and a real click at its centre lands under it.
//   6. Placement: inside the island's hole and the viewport, over no header, seat strip or bottom stack, at 1280x720, 390x844
//      and 844x390. The spec's longest line wraps to two lines at the title size on a desktop, and to at most three at phone
//      width (Jarrod, project card, 2026-11-29 19:54 UTC: "Yes, up to 3 lines"). It stays 16 px inside the hole, and on a phone
//      on its side, where the island is fitted to the hole's height, it is no wider than the hole is tall.
//   7. Resets: a hide clears the line and the queue, and the next line starts a new epoch. A chunk that arrives late starts from
//      the live game: its first line is for a move made after it mounted, never a replay.
//   8. Reduced motion: the line is steady (no animation) for its time.
//   9. Short, wide holes (#2180): at a real host's table, for the seat and a watcher, with a mouse and with touch, at 852x393 and
//      844x390, the line is exactly as wide as the rule allows (310 px, or the hole's height if that is more), and every
//      bank-trade line is on at most three lines: two in a narrow system font, three in a wide one like CI's. It is clear of the
//      header, seat strip, Watching chip, status line and bottom stack, with the island showing above and below it. At 390x844
//      and 1280x720 the line is as wide as before.
//  10. Large text (#2828): at five sideways phone sizes, at 150% and 200% text, the line's text stops growing at 30 px on a 39 px
//      line (20 px on 26 px in a window up to 340 px tall). It is on screen, over no HUD, with every word inside its card.
//      #3081: the same in short windows with a mouse, at 844x390, 852x393 and 956x440, where the text is 20 px on 26 px, also for a
//      bot with a 16-letter name. The bot is on turn there, as it is when it moves: the tray is shorter than on the person's turn. The
//      person holds a Fortune card, which makes that tray as tall as it gets on a bot's turn.
// Zero console errors. Run: npm run bot-moment-centre-prove (SHOTS=1 writes 2x screenshots to docs/proofs/721).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 30_000;
const PORT = Number(process.env.VITE_PORT) || 8497;
const SHOTS = !!process.env.SHOTS;
const SHOT_DIR = SHOTS ? "docs/proofs/721" : "test-results";
mkdirSync(SHOT_DIR, { recursive: true });

// Vite-only hooks, never in a build: the queue and the store's seq when the presenter mounts.
const hook = {
  name: "bot-moment-proof-hook",
  enforce: "pre",
  transform(source, id) {
    if (!id.split("?")[0].endsWith("/src/components/game/BotMoment.tsx")) return;
    const anchor = "const queue = useMemo(() => createBotMomentQueue(setView), []);";
    if (source.split(anchor).length !== 2) throw new Error("BotMoment proof anchor changed");
    // Every line the queue puts up, in order, with the game's seq then: a line that a roll, a turn stamp or a setup prompt takes
    // before it is ever painted is still one the queue showed, and no painted-frame sample can see it.
    const logged = `const queue = useMemo(() => createBotMomentQueue((v) => {
          const id = v.shown?.line.id;
          const log = (window.__botShown ??= []);
          if (id && log.at(-1)?.id !== id) log.push({ id, seq: useGame.getState().state?.seq });
          if (window.__botHold !== 2) setView(v);
        }), []);`;
    return {
      code: source.replace(anchor, logged + `
        window.__botQueue = queue;
        { const add = queue.add; queue.add = (m) => { if (!window.__botHold) add(m); }; }
        useEffect(() => { window.__botMountSeq ??= useGame.getState().state?.seq ?? -1; }, []);`),
      map: null,
    };
  },
};
const vite = await createServer({ plugins: [hook], server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

const errors = [];
let failures = 0;
function check(ok, label, data) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) failures++;
}

// Installed before the app: every frame and every DOM change is checked for two centre moments at once.
function recorder() {
  const r = (window.__bm = { frames: 0, both: [], many: 0, setup: [], lines: [], focus: [], longest: 0 });
  // The longest main-thread task: a timer cannot run while one holds the thread.
  new PerformanceObserver((list) => { for (const e of list.getEntries()) r.longest = Math.max(r.longest, e.duration); }).observe({ type: "longtask", buffered: true });
  let cur = null;
  const seen = new WeakSet();
  const sample = (where) => {
    const all = document.querySelectorAll('[data-testid="bot-moment"]');
    if (all.length > 1) r.many++;
    const bot = all[0];
    const other = document.querySelector('[data-testid="turn-moment"], [data-testid="roll-moment"]');
    if (bot && other) r.both.push({ where, line: bot.dataset.line, other: other.dataset.testid });
    const g = window.__emberisle?.getState();
    const st = g?.state;
    if (bot && st && st.phase.startsWith("setup") && st.current === g.localId) r.setup.push({ where, line: bot.dataset.line, phase: st.phase });
    const id = bot?.dataset.line ?? null;
    // A line that went is closed before the next is opened: React swaps them in one commit.
    if (cur && id !== cur) {
      const l = r.lines.findLast((x) => x.id === cur);
      if (l && l.end === null) {
        l.end = performance.now();
        if (l.focus !== document.activeElement) r.focus.push(cur);
        l.focus = null;
      }
    }
    if (bot && !seen.has(bot)) {
      seen.add(bot);
      const wrap = bot.parentElement;
      r.lines.push({ id, text: bot.textContent, start: performance.now(), at: window.__botQueue?.view().shown?.at, end: null, seq: st?.seq, focus: document.activeElement,
        hidden: wrap.getAttribute("aria-hidden"), live: !!bot.closest("[aria-live]"), dot: !!bot.querySelector("span") });
    }
    cur = id;
  };
  const frame = () => {
    r.frames++;
    sample("frame");
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  new MutationObserver(() => sample("mutation")).observe(document, { childList: true, subtree: true });
}

async function open(view, { reduced = false, scale = 1, slowChunk = 0 } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    hasTouch: !!view.touch,
    isMobile: !!view.touch,
    deviceScaleFactor: scale,
    reducedMotion: reduced ? "reduce" : "no-preference",
  });
  const page = await ctx.newPage();
  const tag = `${view.width}x${view.height}${reduced ? " reduced" : ""}${slowChunk ? " late chunk" : ""}`;
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
  page.on("framenavigated", (f) => f === page.mainFrame() && process.env.DEBUG && console.log("nav", f.url()));
  if (slowChunk) await page.route(/\/src\/components\/game\/BotMoment\.tsx/, async (route) => {
    await new Promise((r) => setTimeout(r, slowChunk));
    await route.continue();
  });
  await page.addInitScript(recorder);
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle?.getState().state, null, { timeout: STEP_MS });
  return { ctx, page, tag };
}

// Plays the person's seat through the store until `until` holds: roll-off, the first legal setup marks, a roll, End turn,
// the AI's own pick for a wayfarer or a discard, No to any ask. Waits `pause` ms before each own setup move, so bot lines
// that wait behind the setup prompt are seen to wait.
async function playUntil(page, until, pause = 0) {
  const ok = await page.evaluate(async ({ until, pause }) => {
    const { chooseBotAction } = await import("/src/lib/game/ai.ts");
    const done = new Function("s", `return (${until})(s)`);
    const g = window.__emberisle;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 1500; i++) {
      const s = g.getState();
      if (s.state && done(s)) return true;
      const st = s.state;
      if (s.offer && s.offer.from !== s.localId) s.answerTrade(false);
      if (st && (st.current === s.localId || (st.discardNeeded?.[s.localId] ?? 0) > 0)) {
        if (st.phase === "rollOff" || st.phase === "roll") s.dispatch({ type: "roll" });
        else if (st.phase.startsWith("setup")) {
          await sleep(pause);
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
  }, { until: until.toString(), pause });
  if (!ok) throw new Error(`stuck before ${until}`);
}

const BOT = '[data-testid="bot-moment"]';
// The longest move line in docs/design/bot-action-moments.md ("Wayfarer move/play"), with this game's seat names.
const LONGEST = "Tide moves the wayfarer to the 8 and takes from Ember";
const LINE = /^(\S+) (lays a path|builds an outpost|raises a stronghold|buys a fortune|places \d+ paths?|moves the wayfarer|plays |discards |trades |offers |made \d+ more moves?)/;

// A line ends when its queue timer runs, 1250 ms after the queue started it, or earlier when the centre is taken. It is never
// up before that start, and a late end is only the page's busy main thread: at most its longest task plus a frame.
function timing(tag, rec) {
  const ended = rec.lines.filter((l) => l.end !== null && typeof l.at === "number");
  const lives = ended.map((l) => Math.round(l.end - l.at));
  const late = Math.max(...lives) - 1250;
  check(ended.length > 0 && ended.every((l) => l.start >= l.at - 1), `${tag}: no line is on screen before the queue starts it`);
  check(late <= rec.longest + 34, `${tag}: no line outlasts 1250 ms beyond the page's longest task (${Math.round(rec.longest)} ms) and two frames`, lives);
  check(lives.some((ms) => ms >= 1250), `${tag}: lines run their full 1250 ms when nothing takes the centre`, lives);
  const starts = rec.lines.filter((l) => typeof l.at === "number").map((l) => l.at);
  check(starts.every((t, i) => i === 0 || t - starts[i - 1] >= 0) && ended.every((l, i) => !rec.lines[rec.lines.indexOf(l) + 1] || rec.lines[rec.lines.indexOf(l) + 1].start >= l.end - 1), `${tag}: each line starts only after the last one is gone`);
}

// Where the line on screen sits, held mid-hold so the box is its steady box. Plays on until a bot line is up.
async function place(page) {
  for (let i = 0; i < 5; i++) {
    await playUntil(page, () => !!document.querySelector('[data-testid="bot-moment"]'));
    const p = await measure(page);
    if (p) return p;
  }
  throw new Error("no bot line to measure");
}
function measure(page) {
  return page.evaluate(async () => {
    let el;
    const until = performance.now() + 3000;
    while (!(el = document.querySelector('[data-testid="bot-moment"]'))) {
      if (performance.now() > until) return null;
      await new Promise(requestAnimationFrame);
    }
    el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
    const box = (n) => { const r = n.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
    const b = box(el);
    const hole = box(el.parentElement);
    const over = [...document.querySelectorAll('header, [data-testid="seat-strip"], [data-hud-stack]')]
      .map((n) => ({ n: n.tagName + (n.dataset.testid ? "#" + n.dataset.testid : ""), r: box(n) }))
      .filter(({ r }) => r.bottom - r.top > 1 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top)
      .map(({ n }) => n);
    const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2;
    const under = document.elementFromPoint(cx, cy);
    return { b, hole, over, vw: innerWidth, vh: innerHeight, cx, cy, stage: el.dataset.stage, text: el.textContent,
      pe: [getComputedStyle(el).pointerEvents, getComputedStyle(el.parentElement).pointerEvents], hit: !!under && !!under.closest('[data-testid="bot-moment"]') };
  });
}
const resume = (page) => page.evaluate(() => document.querySelector('[data-testid="bot-moment"]')?.getAnimations().forEach((a) => a.play()));

async function full(view) {
  const { ctx, page, tag } = await open(view);
  try {
    // Hold each own setup move for 2 s, so lines from the bots' placements are seen waiting behind the prompt.
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 2, 2000);
    await page.waitForTimeout(1500);
    const rec = await page.evaluate(() => ({ ...window.__bm, lines: window.__bm.lines.map(({ focus, ...l }) => l) }));
    const texts = rec.lines.map((l) => l.text);
    check(rec.lines.length >= 6, `${tag}: bot lines show through setup and a round`, rec.lines.length);
    check(texts.every((t) => LINE.test(t)), `${tag}: every line is a bot's public move`, [...new Set(texts.map((t) => t.replace(/^\S+ /, "")))]);
    check(rec.lines.every((l) => l.dot), `${tag}: every line has the bot's seat dot`);
    check(rec.frames > 100 && rec.both.length === 0, `${tag}: no frame or DOM change has a bot line beside the roll moment or turn stamp`, { frames: rec.frames, both: rec.both.slice(0, 4) });
    check(rec.many === 0, `${tag}: one bot line on the page at a time`, rec.many);
    check(rec.setup.length === 0, `${tag}: no bot line while the person has a setup prompt`, rec.setup.slice(0, 4));
    timing(tag, rec);
    check(new Set(rec.lines.map((l) => l.id)).size === rec.lines.length, `${tag}: each line mounts once: no double stamp`);
    check(rec.lines.every((l) => l.hidden === "true" && !l.live), `${tag}: lines are aria-hidden with no live region (the log is the record)`);
    check(rec.focus.length === 0, `${tag}: no line moved focus`, rec.focus);
    // A bot round, with the person's move held, for input and placement.
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    await playUntil(page, (s) => s.state.phase === "main" && s.state.current === s.localId);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "endTurn" }));
    let p = await place(page);
    check(p.pe.every((v) => v === "none") && !p.hit, `${tag}: the line takes no pointer events; what is under it is hit`, p.pe);
    // A click counts only if the line was still up at its point when the press landed.
    let hit = null;
    const focusBefore = await page.evaluate(() => document.activeElement?.tagName);
    for (let i = 0; i < 10 && !hit?.covered; i++) {
      if (i) p = await place(page);
      await page.evaluate(() => {
        window.__down = null;
        addEventListener("pointerdown", (e) => {
          const r = document.querySelector('[data-testid="bot-moment"]')?.getBoundingClientRect();
          window.__down = { tag: e.target.tagName, bot: !!e.target.closest('[data-testid="bot-moment"]'),
            covered: !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom };
        }, { capture: true, once: true });
      });
      await page.mouse.click(p.cx, p.cy);
      hit = await (await page.waitForFunction(() => window.__down, null, { timeout: 5000 })).jsonValue();
    }
    check(hit.covered, `${tag}: the press landed while the line covered its point`, hit);
    check(!hit.bot, `${tag}: a real click at the line's centre lands under it`, hit);
    check((await page.evaluate(() => !document.activeElement?.closest('[data-testid="bot-moment"]'))), `${tag}: the click did not focus the line`, focusBefore);
    await resume(page);
    // The gain signal: this seat's hand count rising (what lights a card's +N in Hand.tsx) takes the centre for the cue's
    // 3000 ms. One Wood is put in the person's hand while a line is up; the line ends at once and waiting lines hold.
    // The gain is put in the same page task that sees the line up: a busy thread can run past the line's 1250 ms between two
    // Playwright calls, and a gain on a bare centre proves nothing. If the line went first, play on to the next one.
    let gain = null;
    for (let i = 0; i < 5 && !gain; i++) {
      await place(page);
      gain = await page.evaluate(async () => {
        const g = window.__emberisle;
        if (!window.__botQueue.view().shown) return null;
        const st = structuredClone(g.getState().state);
        st.players.find((p) => p.id === g.getState().localId).resources.timber += 1;
        const was = window.__botQueue.view().shown?.line.id;
        const at = performance.now();
        g.setState({ state: st });
        await new Promise(requestAnimationFrame);
        const gone = !document.querySelector('[data-testid="bot-moment"]') && window.__botQueue.view().shown === null;
        let back = null;
        while (performance.now() - at < 6000 && back === null) {
          await new Promise((r) => setTimeout(r, 50));
          if (window.__botQueue.view().shown) back = Math.round(performance.now() - at);
        }
        return { was, gone, back, waiting: window.__botQueue.view().waiting.length };
      });
    }
    check(gain.was && gain.gone, `${tag}: a gain on the person's hand ends the line on screen at once`, gain);
    check(gain.back === null || gain.back >= 3000 - 50, `${tag}: no line shows again until the 3000 ms gain cue is over`, gain);

    // The hide reset.
    let hidden = null;
    for (let i = 0; i < 5 && !hidden; i++) {
      await playUntil(page, () => !!document.querySelector('[data-testid="bot-moment"]'));
      hidden = await page.evaluate(async () => {
        let el;
        const until = performance.now() + 3000;
        while (!(el = document.querySelector('[data-testid="bot-moment"]'))) {
          if (performance.now() > until) return null;
          await new Promise(requestAnimationFrame);
        }
        const before = el.dataset.line;
        // The faked hide leaves the page running, and a reset restarts the queue's epoch, so a bot's next move would put up a
        // new line before the count below. From the hide to the count (see the hook) the hold is 1 while the hide's own reset
        // emits, which is the one emit React sees, then 2: moments are dropped and no other emit reaches React. So only the
        // hide's reset can take the old line off the page, and nothing is blocked.
        window.__botHold = 1;
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        document.dispatchEvent(new Event("visibilitychange"));
        const v = window.__botQueue.view();
        window.__botHold = 2;
        return { before, shown: v.shown, waiting: v.waiting.length };
      });
    }
    const before = hidden.before;
    // The queue clears in the hide's own task. React commits the line's removal in its next render task, which a busy thread can
    // run after one frame, so wait for that commit (10 s at most) before the count below is read.
    try {
      await page.waitForFunction(() => !document.querySelector('[data-testid="bot-moment"]'), null, { timeout: 10_000 }).catch(() => {});
      check(hidden.shown === null && hidden.waiting === 0 && (await page.locator(BOT).count()) === 0, `${tag}: a hide clears the line and the queue at once`, hidden);
    } finally {
      await page.evaluate(() => { window.__botHold = 0; });
    }
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // Play on (the person's turn may be next) until the next bot line is up.
    // The line playUntil saw can be gone by the next call on a busy thread, and nobody plays the person's turn meanwhile: read
    // it in the same page task, and play on to the next line if it went.
    let after = null;
    for (let i = 0; i < 5 && !after; i++) {
      await playUntil(page, () => !!document.querySelector('[data-testid="bot-moment"]'));
      after = await page.evaluate(async () => {
        const until = performance.now() + 3000;
        let el;
        while (!(el = document.querySelector('[data-testid="bot-moment"]'))) {
          if (performance.now() > until) return null;
          await new Promise(requestAnimationFrame);
        }
        return el.dataset.line;
      });
    }
    check(Number(after.split("-")[0]) > Number(before.split("-")[0]), `${tag}: after the hide the next line is a new epoch`, [before, after]);
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

// Placement and the screenshot at one size, at 2x.
async function shot(view, name) {
  const { ctx, page, tag } = await open(view, { scale: 2 });
  try {
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId && s.state.turn >= 1);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    await playUntil(page, (s) => s.state.phase === "main" && s.state.current === s.localId);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "endTurn" }));
    // The picture counts only if the same line, and no other centre moment, is up before and after it is taken.
    const up = () => page.evaluate(() => !document.querySelector('[data-testid="roll-moment"], [data-testid="turn-moment"]') && document.querySelector('[data-testid="bot-moment"]')?.dataset.line);
    let p, kept = false;
    for (let i = 0; i < 10 && !kept; i++) {
      // A 2x picture can take longer than a line: hold only the queue's 1250 ms end timer while it is taken (the
      // queue's clock calls setTimeout at each start), then release it.
      await page.evaluate(() => {
        const original = window.setTimeout;
        window.__held = [];
        window.__release = () => {
          window.setTimeout = original;
          if (window.__runBots) window.__emberisle.setState({ runBots: window.__runBots });
          window.__runBots = null;
          window.__held.forEach((fn) => fn());
        };
        window.setTimeout = (fn, ms, ...args) => (ms === 1250 ? (window.__held.push(() => fn(...args)), 0) : original(fn, ms, ...args));
      });
      p = await place(page);
      // The bots wait while it is taken too: a bot's roll that pays the person is a gain, which ends the line (EmberisleApp
      // drives the bots through the store's runBots, and re-arms them when it comes back).
      await page.evaluate(() => {
        const g = window.__emberisle;
        window.__runBots = g.getState().runBots;
        g.setState({ runBots: () => {} });
      });
      const id = await up();
      await page.screenshot({ path: `${SHOT_DIR}/bot-moment-${name}.png` });
      kept = !!id && (await up()) === id;
      await page.evaluate(() => window.__release());
      await resume(page);
    }
    check(kept, `${tag}: the screenshot holds one bot line and no other centre moment`);
    const { b, hole } = p;
    check(b.left >= 0 && b.right <= p.vw && b.top >= 0 && b.bottom <= p.vh, `${tag}: the line is inside the viewport`, b);
    check(b.top >= hole.top - 0.5 && b.bottom <= hole.bottom + 0.5, `${tag}: inside the island's hole`, { b, hole, stage: p.stage });
    check(p.over.length === 0, `${tag}: over no header, seat strip or bottom stack`, p.over);
    check(LINE.test(p.text), `${tag}: reads as a bot's move`, p.text);
    // The spec's longest line, put into the real element: two lines on a desktop, at most three at phone width (Jarrod,
    // project card, 2026-11-29 19:54 UTC), inside the hole with a 16 px gutter (law 4), at its centre spot. useStage (#723) set
    // the line's translate for the short text's box and does not re-measure on a text swap, so that move is taken off for the
    // read: a short line moved above its targets would otherwise put the longest text up to the hole's top (#2239). The moves
    // are bot-moments-prove's. The animation is held in the same task, so the box is the steady one.
    let long = null;
    for (let i = 0; i < 5 && !long; i++) {
      await place(page);
      long = await page.evaluate((text) => {
        const el = document.querySelector('[data-testid="bot-moment"]');
        const node = el && [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
        if (!node) return null;
        el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
        const was = node.data, moved = el.style.translate;
        node.data = text;
        el.style.translate = "0 0px";
        const r = el.getBoundingClientRect(), h = el.parentElement.getBoundingClientRect(), cs = getComputedStyle(el);
        const lines = Math.round((el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight));
        node.data = was;
        el.style.translate = moved;
        const box = (x) => ({ left: x.left, right: x.right, top: x.top, bottom: x.bottom });
        return { b: box(r), hole: box(h), lines, font: `${cs.fontSize}/${cs.lineHeight} ${cs.fontWeight}`, pad: cs.padding, stage: el.dataset.stage, shift: Number(el.dataset.shift) };
      }, LONGEST);
      await resume(page);
    }
    if (view.touch) check(!!long && long.lines >= 2 && long.lines <= 3, `${tag}: the longest line wraps to at most three lines at phone width`, long);
    else check(!!long && long.lines === 2, `${tag}: the longest line wraps to two lines`, long);
    check(!!long && long.b.left >= long.hole.left + 16 - 0.5 && long.b.right <= long.hole.right - 16 + 0.5 && long.b.top >= long.hole.top + 16 - 0.5 && long.b.bottom <= long.hole.bottom - 16 + 0.5,
      `${tag}: the wrapped line is inside the hole with a 16 px gutter`, long);
    // On its side the island is fitted to the hole's height (playOrtho), so a line as wide as the hole would span it.
    const holeH = long ? long.hole.bottom - long.hole.top : 0;
    if (view.width > view.height && view.touch) check(!!long && long.b.right - long.b.left <= holeH + 0.5,
      `${tag}: the longest line is no wider than the hole is tall (the island's fitted size), not the hole's width`, long && { width: long.b.right - long.b.left, holeH });
    check(!!long && long.font === "20px/26px 600" && long.pad === "12px 16px", `${tag}: title type (20/26 px, 600) and 12/16 px padding, on the scales`, long && { font: long.font, pad: long.pad });
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

// #2180: the bank-trade lines on short, wide holes, at a table on a real host: a seat, two bots and a watcher. The game is held
// at the seat's main phase, and the lines go in through the queue. A mouse window this short has the shortest hole (the desktop
// tray is under the island); a phone on its side has its tray beside the island. The bot with the longest name plays the line.
async function wide(touch) {
  const kind = touch ? "touch" : "mouse";
  const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
  const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ACT_RATE: "1000", ACT_CAP: "1000", TURN_MS: "3600000", ROOMS_DIR: rooms, RESULTS_DIR: `${rooms}/results` },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const kill = () => host.kill("SIGKILL");
  process.on("exit", kill);
  const contexts = [];
  try {
    const hostPort = await new Promise((resolve, reject) => {
      host.stdout.on("data", (d) => {
        const m = String(d).match(/listening (\d+)/);
        if (m) resolve(m[1]);
      });
      host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
    });
    const tab = async (who) => {
      const ctx = await browser.newContext({ viewport: { width: 852, height: 393 }, hasTouch: touch, isMobile: touch });
      contexts.push(ctx);
      const page = await ctx.newPage();
      page.on("console", (m) => m.type() === "error" && errors.push(`${kind} ${who}: ${m.text()}`));
      page.on("pageerror", (e) => errors.push(`${kind} ${who}: ${e}`));
      await page.goto(`http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`);
      await page.waitForFunction(() => window.__emberisle);
      return page;
    };
    const seat = await tab("seat");
    await seat.evaluate(() => window.__emberisle.getState().hostTable());
    const code = await (await seat.waitForFunction(() => window.__emberisle.getState().code, null, { timeout: STEP_MS })).jsonValue();
    for (const n of [2, 3]) {
      await seat.evaluate(() => window.__emberisle.getState().addBot());
      await seat.waitForFunction((n) => window.__emberisle.getState().seats.length === n, n, { timeout: STEP_MS });
    }
    await seat.evaluate(() => {
      window.__emberisle.getState().setReady(true);
      window.__emberisle.getState().startTable();
    });
    await seat.waitForFunction(() => window.__emberisle.getState().state, null, { timeout: STEP_MS });
    await playUntil(seat, (s) => s.state.phase === "main" && s.state.current === s.localId);
    const watcher = await tab("watcher");
    await watcher.evaluate((c) => window.__emberisle.getState().watchTable(c), code);
    await watcher.waitForFunction(() => window.__emberisle.getState().spectator && window.__emberisle.getState().state, null, { timeout: STEP_MS });
    for (const [who, page] of [["seat", seat], ["watcher", watcher]]) {
      for (const [width, height] of [[852, 393], [844, 390], touch ? [390, 844] : [1280, 720]]) {
        const tag = `${width}x${height} ${kind} ${who}`;
        await page.setViewportSize({ width, height });
        // The renderer has put the new size's hole on the shell, and the presenter is mounted: __botQueue is set while it renders, and
        // a line added before React commits it is a state update on an unmounted component.
        await page.waitForFunction(([w, h]) => {
          const isle = window.__isle, shell = isle?.renderer.domElement.parentElement;
          if (innerWidth !== w || innerHeight !== h || window.__botMountSeq === undefined || isle.renderer.domElement.clientWidth !== w) return false;
          return Object.entries(isle.insets()).every(([k, v]) => shell.style.getPropertyValue(`--hole-${k}`) === `${v}px`);
        }, [width, height], { timeout: STEP_MS });
        // Up to ten tries: a gain or a stamp on the seat's screen holds the centre for its own time first.
        let got = null;
        for (let i = 0; i < 10 && !got; i++) {
          got = await page.evaluate(async () => {
            const g = window.__emberisle.getState(), bot = g.state.players.filter((p) => p.kind === "bot").reduce((a, b) => (b.name.length > a.name.length ? b : a)), queue = window.__botQueue;
            const name = bot.name.replace(/ \(bot\)$/i, ""), id = `2180-${performance.now()}`;
            queue.reset();
            queue.add({ id, epoch: 1e6, actor: bot.id, text: `${name} trades 4 Wood for 1 Wheat with the bank`, targets: [], kind: "bankTrade" });
            const until = performance.now() + 1000;
            let el;
            while (!(el = document.querySelector(`[data-line="${id}"]`))) {
              if (performance.now() > until) return null;
              await new Promise(requestAnimationFrame);
            }
            el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
            const box = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
            const b = box(el.getBoundingClientRect()), hole = box(el.parentElement.getBoundingClientRect());
            const over = [...document.querySelectorAll('header, [data-testid="seat-strip"], [data-testid="watching-badge"], [data-testid="banner"], [data-hud-stack]')]
              .filter((n) => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top; })
              .map((n) => n.dataset.testid ?? n.tagName);
            const hexes = window.__isle.cueBoxes(g.state.hexes.map((h) => h.id));
            const island = { top: Math.min(...hexes.map((r) => r.top)), bottom: Math.max(...hexes.map((r) => r.bottom)) };
            // Every pair of goods in the same element, all in this task: the most lines any of them takes.
            const cs = getComputedStyle(el), node = [...el.childNodes].find((n) => n.nodeType === Node.TEXT_NODE), was = node.data;
            const goods = ["Wood", "Brick", "Sheep", "Wheat", "Stone"];
            const lines = () => Math.round((el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight));
            const mine = lines();
            let most = 0;
            for (const a of goods) for (const c of goods) if (a !== c) {
              node.data = `${name} trades 4 ${a} for 1 ${c} with the bank`;
              most = Math.max(most, lines());
            }
            node.data = was;
            return { text: was, b, hole, lines: mine, most, over, island, badge: !!document.querySelector('[data-testid="watching-badge"]') };
          });
        }
        if (!got) throw new Error(`${tag}: no bank-trade line came up`);
        const { b, hole, island } = got;
        check(got.badge === (who === "watcher"), `${tag}: control: the Watching chip is up for the watcher alone`);
        if (width > height && height < 400) {
          check(got.lines <= 3 && got.most <= 3, `${tag}: every bank-trade line is on at most three lines`, { lines: got.lines, most: got.most, width: b.right - b.left, height: b.bottom - b.top });
          const allowed = Math.min(hole.right - hole.left - 32, Math.max(hole.bottom - hole.top, 310), 440);
          check(Math.abs(b.right - b.left - allowed) < 0.5, `${tag}: the wrapped line is as wide as the rule allows`, { width: b.right - b.left, allowed });
          const gap = got.most <= 2 ? 12 : 4;
          check(b.top - island.top >= gap && island.bottom - b.bottom >= gap, `${tag}: the island shows above and below the line`, { above: b.top - island.top, below: island.bottom - b.bottom });
          check(b.left >= hole.left + 16 - 0.5 && b.right <= hole.right - 16 + 0.5 && b.top >= hole.top + 16 - 0.5 && b.bottom <= hole.bottom - 16 + 0.5, `${tag}: inside the hole with a 16 px gutter`, { b, hole });
          check(got.over.length === 0, `${tag}: over no header, seat strip, Watching chip, status line or bottom stack`, got.over);
        } else {
          const was = Math.min(hole.right - hole.left - 32, hole.bottom - hole.top, 440);
          check(Math.abs(b.right - b.left - was) < 0.5, `${tag}: the wrapped line is as wide as before #2180`, { width: b.right - b.left, was });
        }
      }
    }
  } catch (e) {
    console.error(`wide ${kind}:`, e);
    failures++;
  } finally {
    for (const ctx of contexts) await ctx.close();
    process.off("exit", kill);
    host.removeAllListeners("exit");
    if (host.exitCode === null) await new Promise((r) => { host.once("exit", r); kill(); });
    rmSync(rooms, { recursive: true, force: true });
  }
}

// #2828, #3081: a bank trade and the longest move at large text, on a phone on its side and in a short window with a mouse.
async function large(touch) {
  const { ctx, page } = await open({ width: 852, height: 393, touch });
  const sizes = touch ? [[568, 320], [667, 375], [678, 466], [852, 393], [956, 440]] : [[844, 390], [852, 393], [956, 440]];
  try {
    await playUntil(page, (s) => s.state.phase === "main" && s.state.current === s.localId);
    if (!touch) {
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.current = st.players.find((p) => p.kind === "bot").id;
        st.players.find((p) => p.id === g.getState().localId).hidden.knight = 1;
        st.seq += 1;
        g.setState({ runBots: () => {}, state: st });
      });
    }
    for (const text of [150, 200]) {
      await page.evaluate((t) => { document.documentElement.style.fontSize = `${(16 * t) / 100}px`; }, text);
      for (const [width, height] of sizes) {
        const tag = `${width}x${height}${touch ? "" : " mouse"} at ${text}% text`;
        await page.setViewportSize({ width, height });
        await page.waitForFunction(([w, h]) => {
          const isle = window.__isle, shell = isle?.renderer.domElement.parentElement;
          if (innerWidth !== w || innerHeight !== h || window.__botMountSeq === undefined || isle.renderer.domElement.clientWidth !== w) return false;
          return Object.entries(isle.insets()).every(([k, v]) => shell.style.getPropertyValue(`--hole-${k}`) === `${v}px`);
        }, [width, height], { timeout: STEP_MS });
        const moves = ["trades 4 Wood for 1 Wheat with the bank", "moves the wayfarer to the 8 and takes from Ember"];
        for (const [move, long] of touch ? moves.map((m) => [m]) : moves.flatMap((m) => [[m], [m, "Maximiliana Wood"]])) {
          // Up to ten tries: a gain or a stamp holds the centre for its own time first.
          let got = null;
          for (let i = 0; i < 10 && !got; i++) {
            got = await page.evaluate(async ([move, long]) => {
              const bot = window.__emberisle.getState().state.players.find((p) => p.kind === "bot"), queue = window.__botQueue;
              const id = `2828-${performance.now()}`;
              queue.reset();
              queue.add({ id, epoch: 1e6, actor: bot.id, text: `${long ?? bot.name.replace(/ \(bot\)$/i, "")} ${move}`, targets: [], kind: "bankTrade" });
              const until = performance.now() + 1000;
              let el;
              while (!(el = document.querySelector(`[data-line="${id}"]`))) {
                if (performance.now() > until) return null;
                await new Promise(requestAnimationFrame);
              }
              el.getAnimations().forEach((a) => { a.pause(); a.currentTime = 600; });
              const box = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
              const range = document.createRange(), cs = getComputedStyle(el);
              range.selectNodeContents(el);
              const b = box(el.getBoundingClientRect());
              const over = [...document.querySelectorAll('header button, [data-testid="seat-strip"], [data-testid="banner"], [data-hud-stack]')]
                .filter((n) => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1 && r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top; })
                .map((n) => n.dataset.testid ?? n.tagName);
              return { b, words: box(range.getBoundingClientRect()), over, type: `${cs.fontSize}/${cs.lineHeight}` };
            }, [move, long]);
          }
          if (!got) throw new Error(`${tag}: no line came up`);
          const { b, words, over, type } = got, line = `${tag}: "${move.split(" ")[0]}" line${long ? ", long name" : ""}`;
          if (!touch) check(type === "20px/26px", `${line}: its text stays 20 px on 26 px`, type);
          else
            check(type === (height <= 340 ? "20px/26px" : "30px/39px"), `${line}: its text stops at the set size`, type);
          check(b.left >= 0 && b.top >= 0 && b.right <= width && b.bottom <= height && over.length === 0, `${line}: on screen and over no HUD`, { b, over });
          check(words.left >= b.left && words.right <= b.right && words.top >= b.top && words.bottom <= b.bottom, `${line}: every word is inside its card`, { b, words });
        }
      }
    }
  } catch (e) {
    console.error("large text:", e);
    failures++;
  } finally {
    await ctx.close();
  }
}

async function late() {
  const { ctx, page, tag } = await open({ width: 1280, height: 720 }, { slowChunk: 6000 });
  try {
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId);
    await page.waitForFunction(() => window.__botMountSeq !== undefined, null, { timeout: STEP_MS });
    // A chunk that mounts after the bots' last setup move has no line to show until they move again, so play on until one is
    // on screen (#2860). Without one, stop after 2 * STEP_MS and fail.
    await page.evaluate((ms) => { window.__lateBy = performance.now() + ms; }, 2 * STEP_MS);
    await playUntil(page, () => {
      if (document.querySelector('[data-testid="bot-moment"]')?.checkVisibility()) window.__lateLine = true;
      return window.__lateLine || performance.now() > window.__lateBy;
    });
    check(await page.evaluate(() => !!window.__lateLine), `${tag}: a bot line shows after the chunk mounted`);
    // The first line the queue showed, painted or not: a line the setup prompt took before a frame is still the first.
    const r = await page.evaluate(() => ({ mount: window.__botMountSeq, first: window.__botShown[0] }));
    check(r.mount > 0 && r.first.seq > r.mount, `${tag}: the first line is for a move after the chunk mounted, not a replay`, r);
    check(/^\d+-1$/.test(r.first.id), `${tag}: nothing from before the mount was queued ahead of it`, r.first.id);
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
    await page.waitForSelector(BOT, { timeout: STEP_MS * 2 }).catch(() => playUntil(page, () => !!document.querySelector('[data-testid="bot-moment"]')));
    // A line lasts 1250 ms, and a busy thread can run past that between two Playwright calls: a computed style read off a line
    // that has gone is empty. So the line is found, held 80 ms and read in one page task, and only while it is still mounted;
    // if it went first, play on to the next line and read that.
    let look = null;
    for (let i = 0; i < 5 && !look; i++) {
      if (i) await playUntil(page, () => !!document.querySelector('[data-testid="bot-moment"]'));
      look = await page.evaluate(async () => {
        let e;
        const until = performance.now() + 3000;
        while (!(e = document.querySelector('[data-testid="bot-moment"]'))) {
          if (performance.now() > until) return null;
          await new Promise(requestAnimationFrame);
        }
        await new Promise((r) => setTimeout(r, 80));
        if (!e.isConnected) return null;
        return { anims: e.getAnimations().length, o: getComputedStyle(e).opacity, tf: getComputedStyle(e).transform };
      });
    }
    check(look.anims === 0 && look.o === "1" && look.tf === "none", `${tag}: reduced motion shows the line steady, no fade`, look);
    await playUntil(page, (s) => s.state.phase === "roll" && s.state.current === s.localId);
    timing(tag, await page.evaluate(() => ({ ...window.__bm, lines: window.__bm.lines.map(({ focus, ...l }) => l) })));
  } catch (e) {
    console.error(`${tag}:`, e);
    failures++;
  } finally {
    await ctx.close();
  }
}

const ONLY = process.env.ONLY;
try {
  if (!ONLY || ONLY === "full") await full({ width: 1280, height: 720 });
  if (!ONLY || ONLY === "shots") {
    await shot({ width: 1280, height: 720 }, "1280x720");
    await shot({ width: 390, height: 844, touch: true }, "390x844");
    await shot({ width: 844, height: 390, touch: true }, "844x390");
  }
  if (!ONLY || ONLY === "wide") {
    await wide(false);
    await wide(true);
  }
  if (!ONLY || ONLY === "large") for (const touch of [true, false]) await large(touch);
  if (!ONLY || ONLY === "late") await late();
  if (!ONLY || ONLY === "reduced") await reduced();
  check(errors.length === 0, "zero console errors", errors);
} finally {
  await browser.close();
  await vite.close();
}
console.log(failures ? `bot-moment-centre-prove: ${failures} failed` : "bot-moment-centre-prove: all passed");
process.exit(failures ? 1 : 0);
