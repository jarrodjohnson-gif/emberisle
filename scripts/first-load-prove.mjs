// #3152: what the page shows before the game's main script has run, on the built page from the real host.
// - 1.6 Mbit/s: the wordmark is painted within 1 s of the page's first bytes, with no error, and it does not move or go
//   away for a frame when the loading screen takes over.
// - A fast load: the wordmark's card never shows in the first 0.4 s, and a load that is done by then never shows it.
// - The main script's download fails: the page asks once more by itself. If that works the game opens; if not it says so,
//   with a Reload that works once the download does. It never reloads itself twice.
// - The main script does not parse, the browser has no modules, or JavaScript is off: the page says which.
// - A page left while it loads shows no error and is not reloaded; if the leaving is called off, it recovers.
//   node scripts/first-load-prove.mjs                 the proof (needs `npm run build`)
//   DIST=<dir> node scripts/first-load-prove.mjs      the same on another build
//   SHOTS=<dir> node scripts/first-load-prove.mjs     also writes a picture of every state
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "./proof-browser.mjs";

const DIST = path.resolve(process.env.DIST ?? fileURLToPath(new URL("../dist/", import.meta.url)));
const SHOTS = process.env.SHOTS;
if (!existsSync(path.join(DIST, "index.html"))) {
  console.log("FAIL no dist/index.html: run npm run build first");
  process.exit(1);
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", DIST, ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const port = await new Promise((resolve) =>
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  }),
);
const URL_ = `http://127.0.0.1:${port}/`;
const MAIN = /\/assets\/index-[\w-]{8}\.js/;
const OFFLINE = "Couldn't load the game. Check your connection.";
const TOO_OLD = "This browser is too old for Emberisle. Update it, or open this page in another browser.";
const NO_JS = "Emberisle needs JavaScript. Turn it on in your browser's settings, then reload this page.";
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 720 };
const JARRODS = [{ width: 440, height: 956 }, { width: 956, height: 440 }];
const SIZES = [PHONE, DESKTOP, { width: 320, height: 568 }, { width: 568, height: 320 }, ...JARRODS];
const TWO = SHOTS ? [PHONE, DESKTOP, ...JARRODS] : [PHONE, DESKTOP];

const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// In the page from its first frame: when the splash can be seen, and where the wordmark is, frame by frame.
const watcher = () => {
  delete window.__emberisleSkipIntro; // the real first visit, loading screen included
  const t = (window.__first = { start: 0, splash: null, app: null, marks: [] });
  const frame = () => {
    const now = performance.now();
    if (!t.start) {
      t.start = now;
      t.paper = getComputedStyle(document.documentElement).backgroundColor;
    }
    const seen = (el) => Boolean(el) && getComputedStyle(el).visibility === "visible" && getComputedStyle(el).display !== "none";
    const splash = document.getElementById("splash");
    if (seen(splash)) t.splash ??= now;
    if (document.querySelector('[data-testid="loading-card"]')) t.app ??= now;
    const h1 = [...document.querySelectorAll("h1")].find(seen);
    const r = h1?.getBoundingClientRect();
    const mark = r ? `${Math.round(r.left)},${Math.round(r.top)}` : "none";
    if (t.marks.at(-1) !== mark) t.marks.push(mark);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
};

async function open(size = PHONE, { js = true, main } = {}) {
  const ctx = await browser.newContext({ viewport: size, javaScriptEnabled: js });
  await ctx.addInitScript(watcher);
  const page = await ctx.newPage();
  const t = { ctx, page, loads: 0, asked: 0, main };
  page.on("framenavigated", (f) => f === page.mainFrame() && t.loads++);
  // `main` answers each request for the main script; without it the script loads.
  await page.route(MAIN, (route) => {
    t.asked++;
    return t.main ? t.main(route, t.asked) : route.continue();
  });
  return t;
}
const drop = (route) => route.abort("connectionreset");
const go = (t) => t.page.goto(URL_, { waitUntil: "commit" });
const says = (page, text) => page.getByText(text, { exact: true }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
const plays = (page) => page.getByTestId("loading-card").waitFor({ timeout: 15_000 }).then(() => true, () => false);
const text = (page) => page.evaluate(() => document.body.innerText.trim());
const shot = (page, name, size) => SHOTS && page.screenshot({ path: path.join(SHOTS, `${name}-${size.width}x${size.height}.png`) });
const at = (size) => `${size.width}x${size.height}`;

// The card, its words and its button all fit on the screen, and no text is cut.
const fits = (page) =>
  page.evaluate(() => {
    const card = document.querySelector("#splash > div");
    if (!card) return { ok: false };
    const c = card.getBoundingClientRect();
    const inner = [...card.children].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.getBoundingClientRect());
    const button = card.querySelector("button").getBoundingClientRect();
    return {
      ok: c.top >= 0 && c.left >= 0 && c.right <= innerWidth && c.bottom <= innerHeight && inner.every((r) => r.top >= c.top && r.bottom <= c.bottom && r.right <= c.right),
      card: [c.left, c.top, c.right, c.bottom].map(Math.round),
      button: Math.round(button.height),
    };
  });

try {
  // --- 1. A slow connection.
  for (const size of TWO) {
    const t = await open(size);
    const cdp = await t.ctx.newCDPSession(t.page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
    await go(t);
    await sleep(1500);
    await shot(t.page, "slow", size);
    const early = await text(t.page);
    await t.page.getByTestId("loading-card").waitFor({ timeout: 40_000 });
    await sleep(300);
    await shot(t.page, "slow-then-game", size);
    const m = await t.page.evaluate(() => ({
      ...window.__first,
      firstByte: performance.getEntriesByType("navigation")[0].responseStart,
      painted: performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null,
      text: document.body.innerText,
    }));
    const wait = m.painted === null ? null : Math.round(m.painted - m.firstByte);
    check(`${at(size)} slow: the wordmark is painted within 1 s of the first bytes`, wait !== null && wait <= 1000 && early.includes("Emberisle"), { ms: wait, gameAt: Math.round(m.app), early });
    check(`${at(size)} slow: no error text and no reload`, !/Couldn't|too old|needs JavaScript/.test(early + m.text) && t.loads === 1);
    const shown = m.marks.filter((v, i) => i > 0 || v !== "none");
    check(`${at(size)} slow: the wordmark stays in one place, with no empty frame, as the game takes over`, m.splash !== null && shown.length === 1, m.marks);
    await t.ctx.close();
  }

  // --- 2. A fast load. The first is not counted: it fills the cache.
  {
    const t = await open();
    const runs = [];
    for (let i = 0; i < 6; i++) {
      await go(t);
      await plays(t.page);
      runs.push(await t.page.evaluate(() => ({ splash: window.__first.splash && Math.round(window.__first.splash - window.__first.start), game: Math.round(window.__first.app - window.__first.start) })));
    }
    runs.shift();
    // A frame may be stamped a little before the animation's own clock.
    check("fast: a load done within 0.4 s never shows the wordmark's card", runs.some((r) => r.splash === null) && runs.every((r) => r.splash === null || r.splash >= 380), runs);
    await t.ctx.close();
    // The same wait with the main script held back, so that a quick game can't hide a card that comes too soon.
    // The stylesheet is held too: it gives the page the same colour, but only once it has arrived.
    const held = await open(PHONE, { main: () => {} });
    await held.page.route(/\/assets\/index-[\w-]{8}\.css/, () => {});
    await go(held);
    await sleep(1500);
    const after = await held.page.evaluate(() => window.__first.splash && Math.round(window.__first.splash - window.__first.start));
    check("held: the card waits 0.4 s, then shows", after !== null && after >= 380 && after <= 800, { after });
    const paper = await held.page.evaluate(() => [window.__first.paper, getComputedStyle(document.getElementById("splash") ?? document.body).backgroundColor]);
    check("held: the first frame already has the card's paper colour, never white", paper[0] === "rgb(241, 239, 233)" && paper[1] === paper[0], paper);
    await held.ctx.close();
  }

  // --- 3. The download fails once: the page gets the game by itself, and the next failure gets its own second try.
  {
    const t = await open(PHONE, { main: (route, n) => (n === 1 ? drop(route) : route.continue()) });
    await go(t);
    check("dropped once: the game opens without a tap", (await plays(t.page)) && t.loads === 2, { loads: t.loads });
    check("dropped once: nothing is left behind", (await t.page.evaluate(() => sessionStorage.getItem("emberisle-first-load-retried"))) === null);
    await t.ctx.close();
  }

  // --- 4. The download keeps failing, on every size.
  for (const size of SIZES) {
    const t = await open(size, { main: drop });
    await go(t);
    check(`${at(size)} dropped: the page says so`, await says(t.page, OFFLINE), await text(t.page));
    const fit = await fits(t.page);
    check(`${at(size)} dropped: it fits`, fit.ok && fit.button >= 44, fit);
    check(`${at(size)} dropped: one more try and no reload`, t.asked === 2 && t.loads === 1, { asked: t.asked, loads: t.loads });
    await shot(t.page, "download-failed", size);
    t.main = undefined;
    await t.page.getByRole("button", { name: "Reload" }).click({ timeout: 2000 }).catch(() => {});
    check(`${at(size)} dropped: Reload opens the game once the download works`, await plays(t.page));
    await t.ctx.close();
  }

  // --- 5. The host answers, but not with the script (an update): one reload, then the words, and no loop. A tunnel whose host
  // is down answers 502 for the page as well, so a reload would swap these words for the tunnel's own page: no reload.
  for (const [status, loads] of [[404, 2], [502, 1]]) {
    const t = await open(PHONE, { main: (route) => route.fulfill({ status, body: "" }) });
    await go(t);
    check(`refused with ${status}: the page says so`, await says(t.page, OFFLINE));
    await sleep(3000);
    check(`refused with ${status}: ${loads === 2 ? "it reloaded itself once only" : "no reload"}`, t.loads === loads, { loads: t.loads, asked: t.asked });
    await t.ctx.close();
  }

  // --- 6. A browser that can't run it.
  for (const size of SIZES) {
    const t = await open(size, { main: (route) => route.fulfill({ contentType: "text/javascript", body: "let old = ;" }) });
    await go(t);
    check(`${at(size)} does not parse: the page says the browser is too old`, await says(t.page, TOO_OLD), await text(t.page));
    const fit = await fits(t.page);
    check(`${at(size)} does not parse: it fits`, fit.ok, fit);
    await shot(t.page, "too-old", size);
    await sleep(1500);
    check(`${at(size)} does not parse: no reload`, t.loads === 1);
    await t.ctx.close();
  }
  {
    // A browser without modules runs `nomodule` scripts and skips the main one.
    const t = await open();
    await t.page.route(URL_, async (route) => {
      const got = await route.fetch();
      const html = await got.text();
      await route.fulfill({ response: got, body: html.replace(/<script type="module"[^>]*><\/script>/, "").replace("<script nomodule>", "<script>") });
    });
    await go(t);
    check("no modules: the page says the browser is too old", await says(t.page, TOO_OLD), await text(t.page));
    await t.ctx.close();
  }
  for (const size of SIZES) {
    const t = await open(size, { js: false });
    await go(t);
    // With JavaScript off the page can't be asked, so its boxes come from the browser.
    const words = t.page.locator("noscript > span");
    const shown = await words.waitFor({ timeout: 5000 }).then(async () => (await words.textContent()) === NO_JS, () => false);
    const box = shown ? await words.boundingBox() : null;
    const card = shown ? await t.page.locator("#splash > div").boundingBox() : null;
    check(`${at(size)} JavaScript off: the page says it needs it, inside the card`, Boolean(box && card) && box.y >= card.y && box.y + box.height <= card.y + card.height && card.y >= 0 && card.y + card.height <= size.height, { box, card });
    check(`${at(size)} JavaScript off: it does not say it is loading`, shown && !(await t.page.getByText("Loading…", { exact: true }).isVisible()));
    await shot(t.page, "javascript-off", size);
    await t.ctx.close();
  }

  // --- 7. The page is left while it loads, and the next page is slow to answer. Safari then cancels the script and reports it
  // as failed (#3135). Chromium reports nothing, so the page is told what Safari would tell it.
  {
    const t = await open(PHONE, { main: (route, n) => (n === 1 ? undefined : route.continue()) });
    await t.page.route("**/elsewhere", () => {});
    await go(t);
    await t.page.getByText("Loading…", { exact: true }).waitFor({ timeout: 5000 }).catch(() => {});
    // Playwright can't ask a page that is leaving, so the page notes its own text, then calls the leaving off.
    await t.page.evaluate(() => {
      setTimeout(() => document.querySelector('script[type="module"]').dispatchEvent(new Event("error")), 200);
      setTimeout(() => {
        window.__during = document.body.innerText.trim();
        window.stop();
      }, 4000);
      location.href = "/elsewhere";
    });
    await sleep(4200);
    const during = (await t.page.evaluate(() => window.__during)) ?? "";
    check("left: no error, no second try and no reload", during.includes("Loading…") && t.loads === 1 && t.asked === 1, { during, loads: t.loads, asked: t.asked });
    check("left, then stayed: the game opens after all", await plays(t.page), { loads: t.loads });
    await t.ctx.close();
  }

  // --- 8. A reload into a table in play: at once, centred, with its own words, as before.
  for (const size of TWO) {
    const t = await open(size, { main: () => {} });
    await t.ctx.addInitScript(() => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code: "K7QP", secret: "x" }));
      localStorage.setItem("emberisle-seat-live", "K7QP");
    });
    await go(t);
    await t.page.getByText("Back to your table…").waitFor({ timeout: 5000 });
    const m = await t.page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const h1 = box(document.querySelector("#splash h1"));
      const p = box([...document.querySelectorAll("#splash p")].find((el) => el.textContent.includes("Back to")));
      return { delay: window.__first.splash - window.__first.start, middle: (h1.top + p.bottom) / 2 - innerHeight / 2, across: h1.left + h1.width / 2 - innerWidth / 2, gap: p.top - h1.bottom, text: document.body.innerText.trim() };
    });
    check(`${at(size)} back to a table: shown at once, centred, with nothing else`, m.delay < 100 && Math.abs(m.middle) <= 1 && Math.abs(m.across) <= 1 && m.gap === 12 && !/Loading|Reload/.test(m.text), m);
    await shot(t.page, "back-to-table", size);
    await t.ctx.close();
  }

  // A real table writes the live key as "<socket address> <code>" (store.ts rememberLive), with the host on the seat.
  // The code alone used to be the only match, so this reload never painted "Back to your table…".
  const home = `ws://127.0.0.1:${port}/`;
  for (const size of TWO) {
    const t = await open(size, { main: () => {} });
    await t.ctx.addInitScript((socket) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code: "K7QP", secret: "x", host: socket }));
      localStorage.setItem("emberisle-seat-live", `${socket} K7QP`);
    }, home);
    await go(t);
    await t.page.getByText("Back to your table…").waitFor({ timeout: 5000 });
    const m = await t.page.evaluate(() => {
      const seen = (el) => Boolean(el) && getComputedStyle(el).visibility === "visible" && getComputedStyle(el).display !== "none";
      const back = [...document.querySelectorAll("#splash .back")].find((el) => el.textContent.includes("Back to"));
      return { delay: window.__first.splash - window.__first.start, shown: seen(back), text: document.body.innerText.trim(), cls: document.documentElement.className };
    });
    check(`${at(size)} back to a table after a real reload: the pre-paint line shows at once`, m.delay < 100 && m.shown && m.cls === "restoring" && !/Loading|Reload/.test(m.text), m);
    await t.ctx.close();
  }
  {
    const t = await open(PHONE, { main: () => {} });
    await t.ctx.addInitScript(() => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code: "K7QP", secret: "x", host: "ws://other.example/" }));
      localStorage.setItem("emberisle-seat-live", "ws://other.example/ K7QP");
    });
    await go(t);
    await sleep(500);
    const shown = await t.page.getByText("Back to your table…").isVisible();
    check("a seat saved for another host does not paint Back to your table", shown === false, { shown });
    await t.ctx.close();
  }
} catch (err) {
  fails.push(String(err));
  console.log(`FAIL ${err.stack ?? err}`);
} finally {
  await browser.close();
}
if (fails.length) {
  console.log(`first-load prove: ${fails.length} failed`);
  process.exit(1);
}
console.log("first-load prove ok");
process.exit(0);
