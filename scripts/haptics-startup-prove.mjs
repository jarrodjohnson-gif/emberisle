import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8114;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
let browser;
try {
  await vite.listen();
  // #3318: the dev server drops a connection that has idled about 6 s, and a route.fetch that reuses it just then reads ECONNRESET.
  // Each route.fetch below asks again on a new connection when that happens (maxRetries covers only that reset).
  browser = await chromium.launch();
  const fast = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await fast.newPage();
  await page.addInitScript(() => {
    window.__buzzes = [];
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: ms => { window.__buzzes.push(ms); return true; } });
  });
  await page.route("**/haptics.tsx*", async route => {
    await new Promise(resolve => setTimeout(resolve, 80));
    const response = await route.fetch({ maxRetries: 2 });
    const headers = response.headers();
    delete headers["content-length"];
    await route.fulfill({ response, headers, body: `${await response.text()}\nwindow.__hapticsReady = true;` });
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  // #1151: the proofs open the title on its Play page, which has no wordmark; its primary button marks the first render.
  await page.getByRole("button", { name: "Play with bots", exact: true }).waitFor({ timeout: 4000 });
  assert.equal(await page.evaluate(() => window.__hapticsReady), true, "fast haptics import must finish before the first render");
  await page.mouse.click(2, 2);
  await page.evaluate(() => window.__emberisle.setState({ offer: {
    tradeId: "first-haptic", from: "other", fromName: "Tide", give: { wool: 1 }, want: { ore: 1 }, until: Date.now() + 60000,
  } }));
  await page.waitForFunction(() => window.__buzzes.length > 0, null, { timeout: 10_000 });
  console.log("fast haptics chunk: title rendered with module ready; first incoming offer buzzed", await page.evaluate(() => window.__buzzes));
  await fast.close();

  const slow = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const stalled = await slow.newPage();
  await stalled.addInitScript(() => {
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: () => true });
    // #3426: three's first WebGL use blocks the main thread after this button is already in the document, so a CDP
    // wait cannot return until that task ends. This mark is the render time. The 5000 ms limit stays on the mark.
    const mark = () => {
      if (window.__startupPlay != null) return;
      for (const button of document.querySelectorAll("button")) {
        if ((button.textContent || "").replace(/\s+/g, " ").includes("Play with bots")) window.__startupPlay = performance.now();
      }
    };
    const watch = () => {
      if (window.__startupWatch || !document.documentElement) return;
      window.__startupWatch = true;
      try { new MutationObserver(mark).observe(document.documentElement, { childList: true, subtree: true, characterData: true }); }
      catch { /* the interval below still marks the button */ }
    };
    watch();
    const timer = setInterval(() => { watch(); mark(); if (window.__startupPlay != null) clearInterval(timer); }, 16);
  });
  await stalled.route("**/haptics.tsx*", async route => {
    await new Promise(resolve => setTimeout(resolve, 6000));
    await route.continue();
  });
  const started = Date.now();
  await stalled.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
  await stalled.getByRole("button", { name: "Play with bots", exact: true }).waitFor({ timeout: 5000 });
  const elapsed = Math.round(await stalled.evaluate(() => performance.timeOrigin + window.__startupPlay) - started);
  assert(elapsed >= 2700 && elapsed < 5000, `stalled haptics must release startup near 3s, got ${elapsed}ms`);
  console.log(`stalled haptics chunk: title rendered after ${elapsed}ms while import remained pending`);
  await slow.close();

  const lateContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const late = await lateContext.newPage();
  const lateErrors = [];
  late.on("pageerror", error => lateErrors.push(String(error)));
  await late.addInitScript(() => {
    window.__buzzes = []; window.__rejoins = 0; window.__roots = 0; window.__registrations = 0;
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: ms => { window.__buzzes.push(ms); return true; } });
  });
  await late.route("**/src/main.tsx*", async route => {
    const response = await route.fetch({ maxRetries: 2 });
    const source = await response.text();
    assert(source.includes("useGame.getState().rejoinTable()") && source.includes("createRoot(document.getElementById"), "bootstrap instrumentation targets exist");
    const body = source.replace("useGame.getState().rejoinTable()", "(window.__rejoins++, useGame.getState().rejoinTable())")
      .replace("createRoot(document.getElementById", "(window.__roots++, createRoot)(document.getElementById");
    const headers = response.headers(); delete headers["content-length"];
    await route.fulfill({ response, headers, body });
  });
  let releaseLate;
  const heldLate = new Promise(resolve => { releaseLate = resolve; });
  let requestedLate;
  const lateRequested = new Promise(resolve => { requestedLate = resolve; });
  await late.route("**/haptics.tsx*", async route => {
    requestedLate();
    await heldLate;
    const response = await route.fetch({ maxRetries: 2 });
    const headers = response.headers(); delete headers["content-length"];
    await route.fulfill({ response, headers, body: `${await response.text()}\nwindow.__registrations++;` });
  });
  try {
    await late.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
    let requestTimer;
    try {
      await Promise.race([lateRequested, new Promise((_, reject) => { requestTimer = setTimeout(() => reject(new Error("late haptics request was not made")), 5000); })]);
    } finally { clearTimeout(requestTimer); }
    await late.getByRole("button", { name: "Play with bots", exact: true }).waitFor({ timeout: 5000 });
    assert.equal(await late.evaluate(() => window.__registrations), 0, "title is interactive before late module registration");
    await late.getByRole("button", { name: "How to play" }).click();
    const howTo = late.getByRole("dialog", { name: "How to play" });
    await howTo.waitFor();
    await howTo.getByRole("button", { name: "Close" }).click();
    assert.equal(await late.evaluate(() => window.__registrations), 0, "title controls work while the module is held");
    releaseLate();
    await late.waitForFunction(() => window.__registrations === 1, null, { timeout: 5000 });
    await late.evaluate(() => window.__emberisle.setState({ offer: {
      tradeId: "late-haptic", from: "other", fromName: "Tide", give: { wool: 1 }, want: { ore: 1 }, until: Date.now() + 60000,
    } }));
    await late.waitForFunction(() => window.__buzzes.length > 0, null, { timeout: 10_000 });
    assert.deepEqual(await late.evaluate(() => ({ registrations: window.__registrations, rejoins: window.__rejoins, roots: window.__roots, buzzes: window.__buzzes })),
      { registrations: 1, rejoins: 1, roots: 1, buzzes: [10] }, "late registration does not repeat startup or the offer haptic");
    assert.deepEqual(lateErrors, [], "late import produces no page errors");
    console.log("late haptics chunk: one registration, rejoin, root and offer buzz after title");
  } finally {
    releaseLate();
    await lateContext.close();
  }
} finally {
  await browser?.close();
  await vite.close();
}
