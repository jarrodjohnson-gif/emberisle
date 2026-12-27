// #1281: the one place the proofs get Playwright's chromium. Every page in a browser launched from here starts with
// `window.__emberisleSkipIntro` set, so the game opens straight on the title, as it did before the startup loading screen.
// loading-screen-prove imports chromium from playwright itself, to test the real screen.
// #1423: launch() also supplies the Chromium path when the caller gives none, so the proofs need not repeat it.
// docs/design/first-minute: `true` also opens the title on its Play page, where every choice is, so a proof presses a choice
// at once. launch({ front: true }) sets "front" instead: the loading screen is skipped and the title opens on its front page
// (first-minute-prove).
// #3099: a practice game is saved, and a page opened again in the same tab goes back to it. Every page load here starts without a
// saved one, as it did before, so a proof that starts practice games view after view still opens on the title each time.
// launch({ saved: true }) keeps the save (practice-save-prove).
import { existsSync } from "node:fs";
import { chromium as real } from "playwright";

const CHROMIUM = "/opt/pw-browsers/chromium";

const skipPast = () => {
  window.__emberisleSkipIntro = true;
};

const skipLoad = () => {
  window.__emberisleSkipIntro = "front";
};

const dropSave = () => {
  try {
    sessionStorage.removeItem("emberisle-practice");
    localStorage.removeItem("emberisle-practice-save");
  } catch {
    // a page without storage has no save
  }
};

async function launch({ front, saved, ...options } = {}) {
  const skipIntro = front ? skipLoad : skipPast;
  const browser = await real.launch({
    ...options,
    executablePath: options.executablePath ?? (process.env.CHROMIUM_PATH || (existsSync(CHROMIUM) ? CHROMIUM : undefined)),
  });
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (o) => {
    const ctx = await newContext(o);
    await ctx.addInitScript(skipIntro);
    if (!saved) await ctx.addInitScript(dropSave);
    return ctx;
  };
  browser.newPage = async (o) => {
    const page = await newPage(o);
    await page.context().addInitScript(skipIntro);
    if (!saved) await page.context().addInitScript(dropSave);
    return page;
  };
  return browser;
}

export const chromium = new Proxy(real, {
  get(target, key) {
    if (key === "launch") return launch;
    const value = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  },
});
