// #1281: the one place the proofs get Playwright's chromium. Every page in a browser launched from here starts with
// `window.__emberisleSkipIntro` set, so the game opens straight on the title, as it did before the startup loading screen.
// loading-screen-prove imports chromium from playwright itself, to test the real screen.
// #1423: launch() also supplies the Chromium path when the caller gives none, so the proofs need not repeat it.
// #3048: it also picks software drawing (SOFTWARE_GL) when the caller passes no args. Without these flags Chromium draws the
// whole page through the same software GPU as the board: at 1280x720 and scale 2 a CI runner managed 2.4 frames a second, 60 with them.
// docs/design/first-minute: `true` also opens the title on its Play page, where every choice is, so a proof presses a choice
// at once. launch({ front: true }) sets "front" instead: the loading screen is skipped and the title opens on its front page
// (first-minute-prove).
import { existsSync } from "node:fs";
import { chromium as real } from "playwright";

const CHROMIUM = "/opt/pw-browsers/chromium";
const SOFTWARE_GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

const skipPast = () => {
  window.__emberisleSkipIntro = true;
};

const skipLoad = () => {
  window.__emberisleSkipIntro = "front";
};

async function launch({ front, ...options } = {}) {
  const skipIntro = front ? skipLoad : skipPast;
  const browser = await real.launch({
    ...options,
    args: options.args ?? SOFTWARE_GL,
    executablePath: options.executablePath ?? (process.env.CHROMIUM_PATH || (existsSync(CHROMIUM) ? CHROMIUM : undefined)),
  });
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (o) => {
    const ctx = await newContext(o);
    await ctx.addInitScript(skipIntro);
    return ctx;
  };
  browser.newPage = async (o) => {
    const page = await newPage(o);
    await page.context().addInitScript(skipIntro);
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
