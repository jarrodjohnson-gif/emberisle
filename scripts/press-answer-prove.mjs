// #3330: every button answers a press. At 390x844 (touch) and 1440x900 (mouse), on a practice table at my turn, the Build
// sheet, a discard and the loading screen's Start:
// (1) a Build row, each tray button, a seat chip, a hand good, a discard pick and Start look different while they are held down:
//     1 px lower and darker. With reduced motion they darken and do not move;
// (2) with a mouse over it, a button is darker than at rest, never lighter;
// (3) a press asks for one sound, on the way down: the click, or the error for a Build row the hand cannot pay;
//     The title's sound button plays its own sound, so its press asks for none; and a held Space clicks once;
// (4) a drag across the tray selects none of its words;
// (5) their words keep 4.5:1 at rest, under the mouse and held down.
// The colours are read from the drawn pixels, so any way of drawing the state counts. Run: npm run press-answer-prove
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { chromium } from "./proof-browser.mjs";

const VIEWS = [
  { name: "390x844 touch", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  { name: "1440x900 mouse", viewport: { width: 1440, height: 900 }, mouse: true },
  { name: "390x844 touch, reduced motion", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" },
];
const CLICK = "click_001.wav";

let base = createGame({ humans: [{ name: "Embery" }], bots: 3, seed: 11 });
while (base.phase !== "roll") base = applyAction(base, base.current, chooseBotAction(base, base.current)).state;

const vite = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, logLevel: "silent" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const failures = [];
let checks = 0;
const check = (ok, msg) => { checks++; if (!ok) { failures.push(msg); console.log(`FAIL ${msg}`); } };

// Every clip the page asks for, by file, whether or not this machine can play it. The music (mp3) starts on any first press.
const hear = () => {
  window.__heard = [];
  HTMLMediaElement.prototype.play = function () {
    const file = new URL(this.src).pathname.split("/").pop();
    if (!file.endsWith(".mp3")) window.__heard.push(file);
    return Promise.resolve();
  };
};

const table = (page, phase, seq) =>
  page.evaluate(([g, phase, seq]) => {
    const me = g.players.find((p) => p.id === "p0");
    g.players = [me, ...g.players.filter((p) => p.id !== "p0")];
    g.current = "p0";
    g.phase = phase;
    g.seq = seq;
    g.dice = [3, 4];
    // An outpost is not affordable (no grain); a path is. The zero is the hand's grey one.
    me.resources = { timber: 4, clay: 3, wool: 2, grain: 0, ore: 1 };
    me.hidden.plenty = 1;
    if (phase === "discard") g.discardNeeded = { p0: 5 };
    window.__emberisle.setState({ screen: "play", mode: "ai", localId: "p0", state: g, buildMode: "none", banner: null, error: null, synced: window.__emberisle.getState().synced + 1 });
  }, [structuredClone(base), phase, seq]);

// The state is steady: no finite animation or transition is running, and two frames are drawn.
const settled = (page) =>
  page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getComputedTiming().iterations === Infinity)
    && new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))), null, { timeout: 10000 });

// The button's fill (the commonest pixel), the worst contrast of its words on that fill, and how far it has sunk.
const look = async (page, el, clip) => {
  await settled(page);
  const png = (await page.screenshot({ clip, scale: "css" })).toString("base64");
  return el.evaluate(async (node, png) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const seen = new Map();
    for (let i = 0; i < data.length; i += 4) { const k = `${data[i]},${data[i + 1]},${data[i + 2]}`; seen.set(k, (seen.get(k) ?? 0) + 1); }
    const fill = [...seen].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
    const lum = (c) => { const [r, g, b] = c.map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const probe = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
    const rgb = (css) => { probe.clearRect(0, 0, 1, 1); probe.fillStyle = css; probe.fillRect(0, 0, 1, 1); return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    let words = Infinity;
    const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      const p = t.parentElement;
      // Words on a chip or pill of their own do not sit on the button's fill, and hidden ones are not drawn.
      if (!t.textContent.trim() || p.closest(".sr-only, .goods-tab, .build-pill, [data-have]")) continue;
      const [a, b] = [lum(rgb(getComputedStyle(p).color)), lum(fill)].sort((x, y) => y - x);
      words = Math.min(words, (a + 0.05) / (b + 0.05));
    }
    return { fill: fill.join(), light: lum(fill), words, top: node.getBoundingClientRect().top };
  }, png);
};

// One button: at rest, under the mouse, held down, and let go away from it (so nothing is chosen).
async function answers(page, view, what, el, { sound = CLICK } = {}) {
  const at = `${view.name}, ${what}`;
  await el.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  await settled(page);
  const box = await el.boundingBox();
  const clip = { x: Math.ceil(box.x) + 3, y: Math.ceil(box.y) + 3, width: Math.floor(box.width) - 7, height: Math.floor(box.height) - 7 };
  const rest = await look(page, el, clip);
  check(rest.words >= 4.5, `${at}: words at rest ${rest.words.toFixed(2)}:1`);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  let held;
  await page.evaluate(() => { window.__heard.length = 0; });
  if (view.mouse) {
    await page.mouse.move(x, y);
    const hover = await look(page, el, clip);
    check(hover.light < rest.light, `${at}: the mouse over it is not darker (${rest.fill} to ${hover.fill})`);
    check(hover.words >= 4.5, `${at}: words under the mouse ${hover.words.toFixed(2)}:1`);
    await page.mouse.down();
    held = await look(page, el, clip);
    check(held.light < hover.light, `${at}: held down is not darker than the mouse over it (${hover.fill} to ${held.fill})`);
  } else {
    // Chromium's driven touches never mark a button active, so the press is a mouse's on a page that has no hover, as on a phone.
    await page.mouse.move(x, y);
    await page.mouse.down();
    held = await look(page, el, clip);
  }
  check(held.light < rest.light, `${at}: held down is not darker (${rest.fill} to ${held.fill})`);
  const sank = held.top - rest.top;
  check(Math.abs(sank - (view.reducedMotion ? 0 : 1)) < 0.05, `${at}: held down it moved ${sank.toFixed(2)} px`);
  check(held.words >= 4.5, `${at}: words held down ${held.words.toFixed(2)}:1`);
  const heard = await page.evaluate(() => [...window.__heard]);
  check(heard.join() === sound, `${at}: a press asked for "${heard.join()}", not "${sound}"`);
  await page.mouse.move(2, 2);
  await page.mouse.up();
  console.log(`${at}: ${rest.fill} -> ${held.fill}, words ${held.words.toFixed(1)}:1, ${heard.join() || "silent"}`);
}

const errors = [];
const open = async (browser, view) => {
  const { name, mouse, loading, ...options } = view;
  const context = await browser.newContext({ deviceScaleFactor: 1, ...options });
  await context.addInitScript(hear);
  await context.addInitScript(() => localStorage.setItem("emberisle-coach-done", "1"));
  // proof-browser.mjs skips the loading screen; the page that looks at its Start takes that back.
  if (loading) await context.addInitScript(() => { delete window.__emberisleSkipIntro; });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(url);
  return page;
};

const browser = await chromium.launch({ paintBoard: "switch" });
try {
  await Promise.all(VIEWS.map(async (view) => {
    const page = await open(browser, view);
    await page.waitForFunction(() => window.__emberisle);
    // The first press of the visit unlocks sound; it is not one of the presses measured here.
    await page.keyboard.press("Shift");
    const mute = page.locator('[data-testid="sound-toggle"]:visible').first();
    await mute.waitFor({ timeout: 20000 });
    await settled(page);
    await answers(page, view, "the title's sound button", mute, { sound: "" });
    let seq = 1000;
    await table(page, "main", ++seq);
    const tray = page.locator(".hud-tray");
    await tray.getByTestId("build-open").waitFor({ timeout: 20000 });
    // The island is drawn behind the seats, then stands still: painting it on through every press takes four times as long.
    await page.waitForFunction(() => window.__isle?.landReady && window.__isle.renders > 0, null, { timeout: 60000 });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => { window.__paintBoard = false; done(); }))));
    await answers(page, view, "Build", tray.getByTestId("build-open"));
    await answers(page, view, "Trade", tray.getByRole("button", { name: "Trade", exact: true }));
    await answers(page, view, "Fortune", tray.getByTestId("fortunes-button"));
    await answers(page, view, "End turn", tray.getByRole("button", { name: "End turn" }));
    await answers(page, view, "a hand good", page.getByTestId("resource-timber"));
    await answers(page, view, "an empty hand good", page.getByTestId("resource-grain"));
    const seat = page.locator(".seat-card > button:visible");
    await answers(page, view, "my seat chip", seat.nth(0));
    await answers(page, view, "a rival's seat chip", seat.nth(1));

    // A held key repeats its keydown. The focus leaves before the key is let go, so nothing opens.
    // Clips start 150 ms apart (sound.ts, GAP_MS), so half a second before and after lets every clip asked for be heard.
    await tray.getByTestId("build-open").focus();
    await page.waitForTimeout(500);
    await page.evaluate(() => { window.__heard.length = 0; });
    for (let i = 0; i < 3; i++) await page.keyboard.down("Space");
    await page.waitForTimeout(500);
    const repeated = await page.evaluate(() => { document.activeElement.blur(); return [...window.__heard]; });
    await page.keyboard.up("Space");
    check(repeated.join() === CLICK, `${view.name}, Build: a held Space asked for "${repeated.join()}", not one click`);

    // (4) From the first good's number to End turn, and across the seats.
    if (view.mouse) {
      for (const [what, from, to] of [["the tray", page.getByTestId("resource-timber"), tray.getByRole("button", { name: "End turn" })], ["the seats", seat.nth(0), seat.nth(3)]]) {
        const [a, b] = [await from.boundingBox(), await to.boundingBox()];
        await page.mouse.move(a.x + 4, a.y + 4);
        await page.mouse.down();
        await page.mouse.move(b.x + b.width - 4, b.y + b.height - 4, { steps: 8 });
        const words = await page.evaluate(() => getSelection().toString());
        await page.mouse.move(2, 2);
        await page.mouse.up();
        check(words === "", `${view.name}: a drag across ${what} selected ${JSON.stringify(words)}`);
      }
    } else {
      const free = await page.evaluate(() => [...document.querySelectorAll(".hud-tray *, .seat-card *")].filter((e) => getComputedStyle(e).userSelect !== "none").length);
      check(free === 0, `${view.name}: ${free} parts of the tray and seats can be selected`);
    }

    await tray.getByTestId("build-open").click();
    await page.getByTestId("build-path").waitFor();
    await answers(page, view, "a Build row", page.getByTestId("build-path"));
    // A row the hand cannot pay for is held down like the others. Its one sound is the error, when it is let go.
    const short = page.getByTestId("build-outpost");
    await answers(page, view, "a Build row I cannot pay", short, { sound: "" });
    await page.evaluate(() => { window.__heard.length = 0; });
    const row = await short.boundingBox();
    await page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
    const refused = await page.evaluate(() => [...window.__heard]);
    check(refused.length === 1 && /^error/.test(refused[0]), `${view.name}, a Build row I cannot pay: a click asked for "${refused.join()}", not one error`);
    await page.keyboard.press("Escape");

    await table(page, "discard", ++seq);
    await page.getByTestId("discard-timber").waitFor();
    await answers(page, view, "a discard pick", page.getByTestId("discard-timber"));
    await page.getByTestId("discard-timber").click();
    await answers(page, view, "a discard put back", page.getByTestId("discard-back-timber"));
    await page.context().close();

    const front = await open(browser, { ...view, loading: true });
    const start = front.locator(".loading-start");
    await front.locator('.loading-start[aria-disabled="false"]').waitFor({ timeout: 60000 });
    await answers(front, view, "Start", start);
    await front.context().close();
  }));
  check(errors.length === 0, `page errors: ${errors.join("; ")}`);
} finally {
  await browser.close();
  await vite.close();
}
if (failures.length) {
  console.log(`press-answer-prove: FAIL ${failures.length} of ${checks} checks`);
  process.exit(1);
}
console.log(`press-answer-prove: ok, ${checks} checks`);
