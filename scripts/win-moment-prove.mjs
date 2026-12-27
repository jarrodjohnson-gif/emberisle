// #541: the win moment before the results. One real practice game, played to its end by the real rules and bots with Ember
// winning and holding the longest path, is loaded one move before the win; the winning state then lands on the live table.
// - Unheld, at 390x844: beats 1, 2 and 3 come in order, then the results, 2.2 s after the first at most by the page's own
//   clock; the goods count up to what the winner gathered; the longest-path markers are off until beat 2 and whole after it.
// - A tap in beat 1, and Space on a computer, go straight to the results with no later beat.
// - Reduced motion: the banner, rings and markers are there at once, with no count.
// - A table that is already over when it lands shows the results with no moment.
// - Held at each beat, at six sizes (one at 200% text with a 16-letter name): the tally and the banner are whole and inside
//   the screen, no text is under 12 px, every building of the winner that is in view has a ring round it, no ring is under
//   the banner, and the tray does not show.
// Every failure is listed before the run fails. Run: npm run win-moment-prove
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction, totalVP } from "../src/lib/game/rules.ts";
import { chromium } from "./proof-browser.mjs";
import { pauseHealthClock } from "./health-clock.mjs";

const STEP_MS = 30_000;
const MAX_MS = 2200;
const LONG = "Wwwwwwwwwwwwwwww";
const PHONE = { tag: "390x844", width: 390, height: 844, touch: true };
const DESK = { tag: "1280x720", width: 1280, height: 720 };
const HELD = [
  { ...PHONE, big: true },
  { tag: "844x390", width: 844, height: 390, touch: true },
  { ...DESK, big: true },
  { tag: "890x626", width: 890, height: 626, touch: true },
  { tag: "568x320", width: 568, height: 320, touch: true },
  { tag: "320x568 at 200% text", width: 320, height: 568, touch: true, text: 200, name: LONG },
];

function play() {
  for (let n = 0; n < 600; n++) {
    let s = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 11 + n });
    let before = s;
    for (let i = 0; s.phase !== "over" && i < 20000; i++) {
      const pid = s.phase === "discard" ? Object.keys(s.discardNeeded)[0] : s.current;
      before = s;
      s = applyAction(s, pid, chooseBotAction(s, pid)).state;
    }
    if (s.phase === "over" && s.winner === "p0" && s.longestRoad === "p0" && before.longestRoad === "p0") return { before, over: s };
  }
  throw new Error("no game ended with Ember winning on the longest path");
}
const game = play();
const winner = game.over.players.find((p) => p.id === "p0");
const points = totalVP(game.over, "p0");
const goods = Object.values(winner.tally.earned);
const homes = game.over.vertices.filter((v) => v.building?.playerId === "p0").map((v) => v.id);

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const PORT = vite.httpServer.address().port;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const failures = [];
const check = (ok, msg) => {
  if (ok) return;
  failures.push(msg);
  console.log(`FAIL ${msg}`);
};

const rename = (g, name) => (name ? { ...g, players: g.players.map((p) => (p.id === "p0" ? { ...p, name } : p)) } : g);

async function open(v, { calm = false, live = true, clock = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch, reducedMotion: calm ? "reduce" : "no-preference" });
  await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
  const page = await ctx.newPage();
  page.setDefaultTimeout(STEP_MS);
  page.on("pageerror", (e) => check(false, `${v.tag}: ${e}`));
  page.on("console", (m) => m.type() === "error" && check(false, `${v.tag}: ${m.text()}`));
  if (clock) await page.clock.install();
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
  if (v.text) await page.addStyleTag({ content: `html { font-size: ${v.text}% !important }` });
  // The chunk is in memory before the win, as the win screen's own prefetch leaves it.
  await page.evaluate(() => import("/src/components/game/chunks.ts").then((m) => Promise.all([m.sheets.prefetch(), m.winMoment.prefetch(), m.winList.prefetch()])));
  if (live) {
    await page.evaluate((g) => {
      const e = window.__emberisle;
      e.getState().startAi();
      e.setState({ runBots: () => {}, state: g });
    }, rename(game.before, v.name));
    // The board, its award markers and the hole the HUD leaves are up.
    await page.waitForFunction(() => window.__isle.awards?.group.children.length > 0 && getComputedStyle(document.querySelector("canvas").parentElement).getPropertyValue("--hole-bottom"));
  }
  // What shows from here on, in order, each with its time since the win landed.
  await page.evaluate(() => {
    window.__log = [];
    const read = () => {
      const m = document.querySelector('[data-testid="win-moment"]');
      return [m, m ? `beat ${m.dataset.beat}` : document.querySelector('[data-testid="win-screen"]') ? "results" : ""];
    };
    new MutationObserver(() => {
      const [, at] = read();
      if (at && window.__log.at(-1)?.at !== at) window.__log.push({ at, ms: performance.now() - window.__won, nums: [], marks: [] });
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-beat"] });
    const look = () => {
      const [m, at] = read();
      const last = window.__log.at(-1);
      if (last && last.at === at) {
        const nums = m && [...m.querySelectorAll('[data-testid="win-tally"] > span + span')].map((s) => Number(s.textContent));
        if (nums?.length) last.nums.push(nums);
        last.marks.push(window.__isle.awards?.group.children.filter((o) => o.userData.key[0] === "e").map((o) => o.scale.x) ?? []);
      }
      requestAnimationFrame(look);
    };
    look();
  });
  return { ctx, page };
}
const win = (page, v) =>
  page.evaluate((g) => {
    window.__won = performance.now();
    window.__emberisle.setState({ state: g });
  }, rename(game.over, v.name));
// For a page opened with `clock`: its own time stops, the win lands, and time then runs 50 ms at a step until the results
// show. A slow machine draws the same moment, only slower.
async function winByClock(page, v) {
  await pauseHealthClock(page);
  await win(page, v);
  for (let ms = 0; ms < 4000 && !(await page.getByTestId("win-screen").count()); ms += 50) await page.clock.runFor(50);
}
const results = (page) => page.getByTestId("win-screen").waitFor();
const seen = (page) => page.evaluate(() => window.__log);
const names = (log) => log.map((l) => l.at).join(", ");

try {
  {
    const { ctx, page } = await open(PHONE, { clock: true });
    await winByClock(page, PHONE);
    await results(page);
    const log = await seen(page);
    check(names(log) === "beat 1, beat 2, beat 3, results", `the beats ran as: ${names(log)}`);
    const total = log.at(-1).ms - log[0].ms;
    check(total >= 1800 && total <= MAX_MS, `the results came ${Math.round(total)} ms after beat 1`);
    const nums = log[0]?.nums ?? [];
    check(nums.length > 1 && nums[0].every((n, i) => n <= goods[i]) && nums[0].some((n, i) => n < goods[i]), `the count starts below the total: ${nums[0]}`);
    check(String(log[1]?.nums.at(-1)) === String(goods), `the count ends at ${log[1]?.nums.at(-1)}, not ${goods}`);
    check(log[0]?.marks[0]?.length && log[0].marks[0].every((s) => s < 0.01), `the longest-path markers show in beat 1: ${log[0]?.marks[0]}`);
    check(log[2]?.marks.at(-1)?.length && log[2].marks.at(-1).every((s) => s === 1), `the longest-path markers are not whole in beat 3: ${log[2]?.marks.at(-1)}`);
    console.log(`unheld: ${log.map((l) => `${l.at} at ${Math.round(l.ms)} ms`).join(", ")}`);
    await ctx.close();
  }
  for (const [v, how] of [[PHONE, "a tap"], [DESK, "Space"]]) {
    const { ctx, page } = await open(v);
    // The skip goes in on the frame beat 1 first shows, so a slow machine cannot reach beat 2 first.
    const skip = page.evaluate((key) => new Promise((r) => {
      const at = () => {
        const m = document.querySelector('[data-testid="win-moment"]');
        if (!m) return requestAnimationFrame(at);
        if (key) m.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
        else m.click();
        r(m.contains(document.elementFromPoint(innerWidth / 2, innerHeight / 2)));
      };
      at();
    }), how === "Space");
    await win(page, v);
    check(await skip, `${v.tag}: the middle of the island is not the moment's to tap`);
    await results(page);
    const log = await seen(page);
    check(!names(log).includes("beat 2") && !names(log).includes("beat 3"), `${v.tag}: ${how} in beat 1 gave ${log.map((l) => `${l.at} ${Math.round(l.ms)}`).join(", ")}`);
    const marks = await page.evaluate(() => window.__isle.awards.group.children.map((o) => o.scale.x));
    check(marks.length && marks.every((s) => s === 1), `${v.tag}: after the skip the award markers are at ${marks}`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(PHONE, { calm: true, clock: true });
    await winByClock(page, PHONE);
    await results(page);
    const log = await seen(page);
    check(names(log) === "beat 3, results", `reduced motion ran as: ${names(log)}`);
    check(log[0].marks.every((m) => m.length && m.every((s) => s === 1)), "reduced motion: a marker changes size");
    check(log.at(-1).ms <= MAX_MS, `reduced motion: the results came after ${Math.round(log.at(-1).ms)} ms`);
    await ctx.close();
  }
  {
    const { ctx, page } = await open(PHONE, { live: false });
    await page.evaluate((g) => {
      window.__won = performance.now();
      window.__emberisle.setState({ screen: "play", mode: "ai", localId: "p0", runBots: () => {}, state: g });
    }, game.over);
    await results(page);
    check(names(await seen(page)) === "results", `a table already over ran as: ${names(await seen(page))}`);
    await ctx.close();
  }
  for (const v of HELD) {
    const { ctx, page } = await open(v);
    // The moment's own timers wait for `beat`, so each beat is measured at rest: from here until the results, a timer of
    // 400 ms or more set by its component is held.
    await page.evaluate(() => {
      const real = window.setTimeout;
      let held;
      window.setTimeout = (f, ms, ...a) => (new Error().stack.includes("WinMoment.tsx") ? ((held = f), 0) : real(f, ms, ...a));
      window.__beat = () => held();
    });
    await win(page, v);
    await page.getByTestId("win-tally").waitFor();
    const read = (testId) =>
      page.evaluate(async (testId) => {
        const el = document.querySelector(`[data-testid="${testId}"]`);
        await Promise.all(document.querySelector('[data-testid="win-moment"]').getAnimations({ subtree: true }).map((a) => a.finished));
        for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
        const box = (n) => {
          const { left, top, right, bottom } = n.getBoundingClientRect();
          return { left, top, right, bottom };
        };
        const kids = [...el.querySelectorAll("*")];
        const b = box(el);
        const rings = [...document.querySelectorAll('[data-testid="win-ring"]')].filter((r) => r.style.visibility !== "hidden").map((r) => ({ id: r.dataset.at, ...box(r), piece: window.__isle.screenOf(r.dataset.at) }));
        const name = el.querySelector(".win-moment-name");
        return {
          b,
          spill: kids.filter((k) => { const c = box(k); return c.left < b.left - 0.5 || c.right > b.right + 0.5 || c.top < b.top - 0.5 || c.bottom > b.bottom + 0.5 || k.scrollWidth > k.clientWidth + 1 && k.clientWidth > 0; }).map((k) => k.textContent),
          small: kids.filter((k) => [...k.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && parseFloat(getComputedStyle(k).fontSize) < 12).map((k) => k.textContent),
          text: el.innerText.split("\n").filter(Boolean),
          name: name && parseFloat(getComputedStyle(name).fontSize),
          rings,
          tray: [...document.querySelectorAll('[data-hud-stack], [data-testid="hud-more-below"]')].some((n) => getComputedStyle(n).visibility !== "hidden"),
        };
      }, testId);
    const whole = (s, what) => {
      check(s.b.left >= 0 && s.b.top >= 0 && s.b.right <= v.width && s.b.bottom <= v.height, `${v.tag}: the ${what} leaves the screen: ${JSON.stringify(s.b)}`);
      check(!s.spill.length, `${v.tag}: the ${what} cuts or spills ${JSON.stringify(s.spill)}`);
      check(!s.small.length, `${v.tag}: the ${what} has text under 12 px: ${s.small}`);
      check(!s.tray, `${v.tag}: the tray shows behind the ${what}`);
    };
    const one = await read("win-tally");
    whole(one, "tally");
    check(!one.rings.length, `${v.tag}: a ring shows in beat 1`);
    await page.evaluate(() => window.__beat());
    await page.getByTestId("win-ring").first().waitFor({ state: "attached" });
    await page.evaluate(() => window.__beat());
    await page.getByTestId("win-banner").waitFor();
    const s = await read("win-banner");
    whole(s, "banner");
    check(s.text[0] === `${v.name ?? "Ember"} wins` && s.text[1] === `${points} points` && s.text[2] === "Tap for scores", `${v.tag}: the banner reads ${JSON.stringify(s.text)}`);
    if (v.big) check(s.name === 56, `${v.tag}: the name is ${s.name} px`);
    check(s.rings.length === homes.length && s.rings.every((r) => homes.includes(r.id)), `${v.tag}: rings on ${s.rings.map((r) => r.id)}, buildings on ${homes}`);
    for (const r of s.rings) {
      check(r.piece.x > r.left && r.piece.x < r.right && r.piece.y > r.top && r.piece.y < r.bottom, `${v.tag}: the ring for ${r.id} is off its piece`);
      check(r.right <= s.b.left || r.left >= s.b.right || r.bottom <= s.b.top || r.top >= s.b.bottom, `${v.tag}: the banner covers the ring for ${r.id}`);
    }
    await page.evaluate(() => window.__beat());
    await results(page);
    await page.waitForFunction(() => document.activeElement?.dataset.testid === "win-menu");
    console.log(`held ${v.tag}: name ${s.name} px, ${s.rings.length} rings`);
    await ctx.close();
  }
} catch (e) {
  check(false, String(e?.stack ?? e));
}
await browser.close();
await vite.close();
if (failures.length) {
  console.log(`win-moment-prove: ${failures.length} failed`);
  process.exit(1);
}
console.log("win-moment-prove: all passed");
process.exit(0);
