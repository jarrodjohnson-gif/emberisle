// #1281: the one place the proofs get Playwright's chromium. Every page in a browser launched from here starts with
// `window.__emberisleSkipIntro` set, so the game opens straight on the title, as it did before the startup loading screen.
// loading-screen-prove imports chromium from playwright itself, to test the real screen.
// #1423: launch() also supplies the Chromium path when the caller gives none, so the proofs need not repeat it.
// #3048: it also picks software drawing (SOFTWARE_GL) when the caller passes no args. Without these flags Chromium draws the
// whole page through the same software GPU as the board: at 1280x720 and scale 2 a CI runner managed 2.4 frames a second, 60 with them.
// launch({ paintBoard: false }) is for a proof that never looks at the 3D board's pixels: the board still builds, moves, answers
// taps and runs its frames, but its WebGL draw and clear calls do nothing. In CI's software GL those pixels keep all four cores busy (paint-board-prove).
// A proof that can save pictures for a person paints when it is asked for them: launch({ paintBoard: !!process.env.SHOTS }).
// launch({ paintBoard: "switch" }) starts with the board painted and lets the proof stop and restart it: page.evaluate(() => { window.__paintBoard = false; }).
// It is for a proof that looks at the pixels of a few frames only; it must paint those frames again before it looks.
// docs/design/first-minute: `true` also opens the title on its Play page, where every choice is, so a proof presses a choice
// at once. launch({ front: true }) sets "front" instead: the loading screen is skipped and the title opens on its front page
// (first-minute-prove).
// #3099: a practice game is saved, and a page opened again in the same tab goes back to it. Every page load here starts without a
// saved one, as it did before, so a proof that starts practice games view after view still opens on the title each time.
// launch({ saved: true }) keeps the save (practice-save-prove).
// #3262: in pass and play the next seat taps "Show my hand" on a cover before its hand shows. A page here taps it the moment it
// comes, before it is ever drawn, so a proof about the table meets the table. launch({ cover: true }) leaves it to the proof
// (pass-cover-prove).
// #3063: on a Linux machine that draws system-ui in Inter, text is drawn in DejaVu Sans, as CI does. It is wider, so text that
// fits in Inter was cut off in CI. PROOF_FONT=system keeps the machine's own font.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium as real, devices, webkit as realWebkit } from "playwright";

const CHROMIUM = "/opt/pw-browsers/chromium";
const SOFTWARE_GL = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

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

const tapCover = () => {
  new MutationObserver(() => {
    const show = document.querySelector('[data-testid="pass-cover"] button');
    // Only where the game means it: a cover on a practice or online table stays up, for the proof that meets it to fail on.
    if (show && window.__emberisle?.getState().mode === "hotseat") show.click();
  }).observe(document, { childList: true, subtree: true });
};

const CI_FONTS = fileURLToPath(new URL("./fixtures/ci-fonts.conf", import.meta.url));

// The family `system-ui` resolves to, or null where fontconfig is missing (macOS, Windows).
function systemFont(env) {
  try {
    return execFileSync("fc-match", ["-f", "%{family}", "system-ui"], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

// The browser's environment: `env` as it is in CI and where the default is already CI's font, or with ci-fonts.conf added.
let said = false;
function withCiFont(env) {
  if (process.platform !== "linux" || env.CI || env.PROOF_FONT === "system" || env.FONTCONFIG_FILE) return env;
  const own = systemFont(env);
  if (own === null || own.startsWith("DejaVu Sans")) return env;
  const ci = { ...env, FONTCONFIG_FILE: CI_FONTS };
  const got = systemFont(ci);
  const ok = got?.startsWith("DejaVu Sans");
  if (!said) {
    said = true;
    console.error(ok
      ? `proof-browser: text is drawn in DejaVu Sans, as in CI, not in this machine's ${own}. PROOF_FONT=system keeps ${own}.`
      : `proof-browser: CI draws text in DejaVu Sans and this machine in ${got ?? own}, so text widths here can differ from CI.`);
  }
  return ok ? ci : env;
}

const skipPaint = (on) => {
  window.__paintBoard = on;
  const draws = ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"];
  const clears = ["clear", "clearBufferfv", "clearBufferfi", "clearBufferiv", "clearBufferuiv", "blitFramebuffer"];
  const gl = window.WebGL2RenderingContext.prototype;
  for (const name of [...draws, ...clears]) {
    const real = gl[name];
    gl[name] = function (...args) {
      if (window.__paintBoard) real.apply(this, args);
    };
  }
};

async function launch({ front, saved, cover, paintBoard = true, ...options } = {}) {
  if (typeof paintBoard !== "boolean" && paintBoard !== "switch") throw new Error(`paintBoard must be true, false or "switch", not ${paintBoard}`);
  const skipIntro = front ? skipLoad : skipPast;
  const browser = await real.launch({
    ...options,
    args: options.args ?? SOFTWARE_GL,
    env: withCiFont(options.env ?? process.env),
    executablePath: options.executablePath ?? (process.env.CHROMIUM_PATH || (existsSync(CHROMIUM) ? CHROMIUM : undefined)),
  });
  const newContext = browser.newContext.bind(browser);
  const newPage = browser.newPage.bind(browser);
  browser.newContext = async (o) => {
    const ctx = await newContext(o);
    await ctx.addInitScript(skipIntro);
    if (paintBoard !== true) await ctx.addInitScript(skipPaint, paintBoard === "switch");
    if (!saved) await ctx.addInitScript(dropSave);
    if (!cover) await ctx.addInitScript(tapCover);
    return ctx;
  };
  browser.newPage = async (o) => {
    const page = await newPage(o);
    await page.context().addInitScript(skipIntro);
    if (paintBoard !== true) await page.context().addInitScript(skipPaint, paintBoard === "switch");
    if (!saved) await page.context().addInitScript(dropSave);
    if (!cover) await page.context().addInitScript(tapCover);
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

// Playwright's phone descriptions: screen size, scale, touch and user agent.
export { devices };

// #3113: WebKit, the engine of Safari and of every browser on an iPhone, for webkit-prove. It takes none of the Chromium flags
// or paths above. Its pages open on the title like the others; `newContext({ intro: true })` keeps the startup loading screen.
export const webkit = {
  async launch(options = {}) {
    const browser = await realWebkit.launch({ ...options, env: withCiFont(options.env ?? process.env) });
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async ({ intro, ...o } = {}) => {
      const ctx = await newContext(o);
      if (!intro) await ctx.addInitScript(skipPast);
      return ctx;
    };
    return browser;
  },
};
