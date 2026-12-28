// #3382: behind the loading screen's opaque sky the island draws only what has changed, on the built page with the full board.
// - By 100% it has drawn at most 8 frames and 895 draw calls (a fifth of the 4,478 counted before #3382).
// - The bar shows that the board is in before the frame that draws it, which can hold the page for a second.
// - While Start waits, 120 animation frames pass with no draw at all, with motion and under reduced motion.
// - A resize there, and a graphics context that is lost and comes back, each draw the island again, and then it rests.
// - Start: the island is drawing again before the sky first lets it through.
// - The shore's code is asked for before the board shows. If that load fails, it is asked for once more, and the shore shows.
// - Under reduced motion, a page hidden for longer than the 1 s draw hold as the board comes in still reaches 100%.
//   node scripts/hidden-draws-prove.mjs     (needs `npm run build`; port from VITE_PORT, default 8582)
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { preview } from "vite";
import { chromium } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8582;
const URL_ = `http://127.0.0.1:${PORT}/`;
const shore = readdirSync("dist/assets").find((f) => /^harbor-jelly-[\w-]+\.js$/.test(f));
assert.ok(shore, "built harbor-jelly chunk (run npm run build)");
const STEP = { timeout: 120_000 };

function check(ok, label, data) {
  assert.ok(ok, label + (data === undefined ? "" : " " + JSON.stringify(data)));
  console.log("ok  " + label + (data === undefined ? "" : " " + JSON.stringify(data)));
}

const vite = await preview({ preview: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

async function open({ reducedMotion = "no-preference", before = async () => {} } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    // proof-browser.mjs skips the loading screen; this proof is about it.
    delete window.__emberisleSkipIntro;
    localStorage.setItem("emberisle-jelly", "full");
    window.__draws = 0;
    for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
      const draw = WebGL2RenderingContext.prototype[name];
      WebGL2RenderingContext.prototype[name] = function (...args) {
        window.__draws++;
        return draw.apply(this, args);
      };
    }
    // Every value of the bar with the frames drawn by then, and the counts when it first reads 100%.
    window.__bar = [];
    new MutationObserver((_, seen) => {
      const value = Number(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? 0);
      if (value !== window.__bar.at(-1)?.[0]) window.__bar.push([value, window.__isle?.renders ?? 0]);
      if (value !== 100) return;
      window.__at100 = { frames: window.__isle.renders, draws: window.__draws };
      seen.disconnect();
    }).observe(document, { subtree: true, childList: true, attributes: true });
    // Frames drawn and draw calls made while `n` animation frames pass.
    window.__during = (n) =>
      new Promise((done) => {
        const from = [window.__isle.renders, window.__draws];
        const step = () => (n-- > 0 ? requestAnimationFrame(step) : done([window.__isle.renders - from[0], window.__draws - from[1]]));
        step();
      });
  });
  await before(page);
  await page.goto(URL_, { waitUntil: "domcontentloaded" });
  return { ctx, page, errors };
}

const at100 = (page) => page.waitForFunction(() => window.__at100, null, STEP).then((h) => h.jsonValue());
const drawnSince = (page, frames) => page.waitForFunction((n) => window.__isle.renders > n, frames, STEP);
const frames = (page) => page.evaluate(() => window.__isle.renders);
const press = (page) => page.getByRole("button", { name: "Start", exact: true }).click();
// The changes that come with a step (a resize settles over a few frames) are drawn first; then nothing is.
async function rests(page, label) {
  await page.evaluate(() => window.__during(30));
  const drawn = await page.evaluate(() => window.__during(120));
  check(drawn[0] === 0 && drawn[1] === 0, `${label}: 120 animation frames pass and the island draws nothing`, drawn);
}

try {
  {
    const { ctx, page, errors } = await open();
    const n = await at100(page);
    check(n.frames <= 8 && n.draws <= 895, "motion: at most 8 frames and 895 draw calls by 100%", n);
    // 85% and up: the board's scenes count (LoadingScreen.tsx).
    const bar = await page.evaluate(() => window.__bar);
    check(bar.some(([value, drawn]) => value >= 85 && value < 100 && drawn < n.frames), "the bar shows that the board is in before the frame that draws it", bar);
    const fetched = await page.evaluate(() => {
      const shore = performance.getEntriesByType("resource").find((e) => /\/harbor-jelly-/.test(e.name) && e.initiatorType !== "fetch");
      return { asked: Math.round(shore.startTime), shown: Math.round(performance.getEntriesByName("props-end")[0].startTime) };
    });
    check(fetched.asked < fetched.shown && (await page.evaluate(() => !!window.__isle.shore)), "the shore's code is asked for before the board shows", fetched);
    await rests(page, "waiting on Start");

    let was = await frames(page);
    await page.setViewportSize({ width: 844, height: 390 });
    await drawnSince(page, was);
    await page.waitForFunction(() => window.__isle.renderer.domElement.width === Math.round(844 * window.__isle.renderer.getPixelRatio()), null, STEP);
    await rests(page, "turned sideways while waiting");

    await page.evaluate(() => {
      window.__lose = window.__isle.renderer.getContext().getExtension("WEBGL_lose_context");
      window.__lose.loseContext();
    });
    await page.waitForFunction(() => window.__isle.renderer.getContext().isContextLost(), null, STEP);
    was = await frames(page);
    await page.evaluate(() => window.__lose.restoreContext());
    await drawnSince(page, was);
    await rests(page, "graphics context lost and back while waiting");

    // The first animation frame whose sky lets the island through, and the frames the island had drawn since Start by then.
    await page.evaluate(() => {
      const from = window.__isle.renders;
      const sky = document.querySelector(".loading-sky");
      const look = () => {
        const clear = sky.getContext("2d").getImageData(sky.width >> 1, sky.height >> 1, 1, 1).data[3] < 255;
        if (clear) window.__clear = { drawn: window.__isle.renders - from };
        else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await press(page);
    const clear = await page.waitForFunction(() => window.__clear, null, STEP).then((h) => h.jsonValue());
    check(clear.drawn > 0, "Start: the island draws again before the sky lets it through", clear);
    await page.getByTestId("loading-card").waitFor({ state: "detached", ...STEP });
    was = await frames(page);
    await drawnSince(page, was + 5);
    check(errors.length === 0, "motion: no browser errors", errors);
    await ctx.close();
  }

  {
    const asked = [];
    const { ctx, page } = await open({
      before: async (page) => {
        // The one-time reload for a stale deploy (lazy.ts) is marked as spent, so this page goes on.
        await page.addInitScript((url) => sessionStorage.setItem("emberisle-chunk-reloaded", JSON.stringify([url])), `${URL_}assets/${shore}`);
        await page.route("**/assets/harbor-jelly-*", (route) => {
          asked.push(route.request().url());
          return asked.length === 1 ? route.abort() : route.continue();
        });
      },
    });
    await at100(page);
    check(asked.length === 2 && (await page.evaluate(() => !!window.__isle.shore)), "the shore's first load fails: it is asked for again and shows by 100%", asked.map((u) => u.split("/").pop()));
    await ctx.close();
  }

  {
    const { ctx, page, errors } = await open({
      reducedMotion: "reduce",
      before: (page) => page.addInitScript(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => !!window.__away })),
    });
    // Hidden once the first frame is out, until 1.5 s after the board and its shore have come in.
    await page.waitForFunction(() => window.__isle?.renders > 0 && (window.__away = true), null, STEP);
    await page.waitForFunction(() => {
      if (window.__isle.landReady && window.__isle.shore) window.__in ??= performance.now();
      return performance.now() - window.__in > 1500;
    }, null, STEP);
    check(await page.evaluate(() => !window.__at100), "reduced motion, page hidden as the board comes in: the bar waits");
    await page.evaluate(() => (window.__away = false));
    const n = await at100(page);
    check(n.frames <= 8 && n.draws <= 895, "reduced motion, the page is back: 100%, in at most 8 frames and 895 draw calls", n);
    await rests(page, "reduced motion, waiting on Start");
    await press(page);
    await page.getByTestId("loading-card").waitFor({ state: "detached", ...STEP });
    check(errors.length === 0, "reduced motion: no browser errors", errors);
    await ctx.close();
  }
  console.log("hidden-draws-prove: PASS");
} finally {
  await browser.close();
  await vite.close();
}
