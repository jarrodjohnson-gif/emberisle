// #3090: the parts the game plays on without (stickers, sounds, sea sound, shore, dock marks, soft shadows) come back after a
// failed download, and a download that keeps failing is asked for at a sensible pace. On the built dist/ (vite preview) and the
// rules host. "Cut once" refuses a chunk's first request and lets the later ones through; the part must work at its next use,
// with no reload and no page error. "Always cut" refuses every request: a few requests, no page error, and a playable table.
// Run npm run build first. DIST_DIR points it at another build (main's, to see it fail).
//   -- stickers sounds     only these cases
//   -- --engine webkit     in Safari's engine, whose errors do not name the file and which never asks twice for the same URL
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, webkit } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8473;
const args = process.argv.slice(2);
const at = args.indexOf("--engine");
const [, ENGINE] = at < 0 ? [null, "chromium"] : args.splice(at, 2);
assert.ok(["chromium", "webkit"].includes(ENGINE), `--engine ${ENGINE}: chromium or webkit`);
const DIST = path.resolve(process.env.DIST_DIR ?? fileURLToPath(new URL("../dist/", import.meta.url)));
assert.ok(existsSync(`${DIST}/index.html`), "no dist/index.html: run npm run build first");
const files = readdirSync(`${DIST}/assets`);
const chunkFile = (name) => files.find((f) => new RegExp(`^${name}-[\\w-]{8}\\.js$`).test(f)) ?? assert.fail(`no ${name} chunk in the build`);

const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results`, OPEN_CAP: "100" },
});
process.on("exit", () => {
  host.kill();
  rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const hostPort = await new Promise((resolve, reject) => {
  host.once("exit", (code) => reject(new Error(`host exited ${code}`)));
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  });
});
const server = await preview({ build: { outDir: DIST }, preview: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
const url = `http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`;
const browser = ENGINE === "webkit" ? await webkit.launch() : await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};
const until = async (cond, ms = 20_000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 50));
  }
  return true;
};

// A page whose requests for `chunks` are refused: every one, or the first of each and any later one for the same address, as
// a browser that remembers a failed module would; only a retry under a fresh query gets through. The session has had its one
// reload for each file (chunk-fail-prove covers that), so a refused file never reloads the title here.
async function open(name, chunks, { always = false, storage = {} } = {}) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const t = { page, asked: Object.fromEntries(chunks.map((c) => [c, []])), errors: [], loads: 0 };
  page.on("load", () => t.loads++);
  page.on("pageerror", (e) => t.errors.push(String(e)));
  for (const c of chunks) {
    await page.route(new RegExp(`/assets/${chunkFile(c)}`), (route) => {
      t.asked[c].push(Date.now());
      return always || t.asked[c].length === 1 || !route.request().url().includes("retry=") ? route.abort("failed") : route.continue();
    });
  }
  await page.addInitScript(({ name, storage, reloaded }) => {
    localStorage.setItem("emberisle-name", name);
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
    sessionStorage.setItem("emberisle-chunk-reloaded", JSON.stringify(reloaded));
    window.__plays = [];
    HTMLMediaElement.prototype.play = function () {
      window.__plays.push(this.src.split("/").pop());
      return Promise.resolve();
    };
  }, { name, storage, reloaded: chunks.map((c) => `http://127.0.0.1:${PORT}/assets/${chunkFile(c)}`) });
  await page.goto(url);
  await page.getByRole("button", { name: "Play with bots", exact: true }).waitFor({ timeout: 30_000 });
  return t;
}
const played = (t, file) => t.page.evaluate((f) => window.__plays.filter((p) => p === f).length, file);
const failedOnce = (t, c) => until(() => t.asked[c].length >= 1);
const hostTable = async (t) => {
  await t.page.getByRole("button", { name: "Host a table" }).click();
  await t.page.getByTestId("table-code").waitFor({ timeout: 30_000 });
};
const openStickers = async (t) => {
  await t.page.locator("#chat-tab-sounds").click();
  await t.page.getByTestId("sounds-tab").waitFor();
};
const stickers = (t) => t.page.getByTestId("sounds-tab").locator("img").count();
// Back past the first wait (2 s): the connection is there again and the player goes on.
const wait = (t) => t.page.waitForTimeout(2200);
const clean = (what, t) => check(`${what}: no page error and no reload`, t.errors.length === 0 && t.loads === 1, { errors: [...new Set(t.errors)], count: t.errors.length, loads: t.loads });
const play = async (t) => {
  await t.page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await t.page.waitForFunction(() => window.__emberisle?.getState().screen === "play" && window.__isle?.docks.length > 0, null, { timeout: 60_000 });
};
const dealAgain = (t) => t.page.evaluate(() => window.__emberisle.getState().startHotseat(4));
// The dock marks: the one mesh painted from the 256-wide atlas.
const marks = (t) => t.page.evaluate(() => {
  let n = 0;
  window.__isle.scene.traverse((o) => { if (o.isMesh && o.material?.map?.image?.width === 256 && o.material.map.image.height > 256) n++; });
  return n;
});

const cases = {
  async stickers() {
    for (const c of ["Sticker", "emotes"]) {
      const t = await open("Ember", [c]);
      await hostTable(t);
      await openStickers(t);
      await failedOnce(t, c);
      check(`${c} cut once: the open tray fills in by itself`, await until(async () => (await stickers(t)) >= 10, 8000), { stickers: await stickers(t), requests: t.asked[c].length });
      await t.page.locator("#chat-tab-chat").click();
      await openStickers(t);
      check(`${c} cut once: the tray opened again shows its stickers`, await until(async () => (await stickers(t)) >= 10, 8000), { stickers: await stickers(t), requests: t.asked[c].length });
      clean(`${c} cut once`, t);
      await t.page.close();
    }
  },
  // The bell rings when a friend named Pickle sits down (trade-sound), and its clip is named in sound-extra.
  async sounds() {
    const t = await open("Ember", ["trade-sound", "ambience"]);
    await failedOnce(t, "trade-sound");
    await wait(t);
    const sea = [];
    t.page.on("request", (r) => { if (r.url().endsWith("amb_sea.mp3")) sea.push(r.url()); });
    await hostTable(t);
    const friend = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    await friend.addInitScript(() => localStorage.setItem("emberisle-name", "Pickle"));
    await friend.goto(`${url}&code=${await t.page.getByTestId("table-code").textContent()}`);
    await friend.getByTestId("join-table").click();
    check("trade-sound cut once: the next sound it picks plays", await until(async () => (await played(t, "lucke_diggler.mp3")) === 1, 8000), { requests: t.asked["trade-sound"].length });
    check("ambience cut once: the sea sound still starts", await until(() => sea.length === 1, 8000), { requests: t.asked.ambience.length, sea: sea.length });
    clean("trade-sound and ambience cut once", t);
    await friend.close();
    await t.page.close();

    const g = await open("Ember", ["sound-extra"]);
    await hostTable(g);
    await openStickers(g);
    const gong = g.page.getByRole("button", { name: "Play sound Gong" });
    await gong.click();
    await failedOnce(g, "sound-extra");
    await wait(g);
    check("sound-extra cut once: the tap that lost its file stays silent", (await played(g, "sb_gong.mp3")) === 0);
    await gong.click(); // waits for the chip's own 3 s rest
    check("sound-extra cut once: the next tap plays", await until(async () => (await played(g, "sb_gong.mp3")) === 1, 8000), { requests: g.asked["sound-extra"].length });
    clean("sound-extra cut once", g);
    await g.page.close();
  },
  async board() {
    const t = await open("Ember", ["dock-marks", "ssao-attach"], { storage: { "emberisle-jelly": "lite" } });
    await play(t);
    await failedOnce(t, "dock-marks");
    check("dock-marks cut once: the same board gets its marks", await until(async () => (await marks(t)) === 1), { requests: t.asked["dock-marks"].length });
    check("ssao-attach cut once: the soft shadows are in", await until(() => t.page.evaluate(() => Boolean(window.__isle.ssao))), { requests: t.asked["ssao-attach"].length });
    clean("dock-marks and ssao-attach cut once", t);
    await t.page.close();
  },
  async shore() {
    const t = await open("Ember", ["harbor-jelly"], { storage: { "emberisle-jelly": "full" } });
    const shore = () => t.page.evaluate(() => Boolean(window.__isle?.shore));
    check("harbor-jelly cut once: the same board gets its shore", (await until(() => t.asked["harbor-jelly"].length >= 1, 90_000)) && (await until(shore, 30_000)), { requests: t.asked["harbor-jelly"].length });
    clean("harbor-jelly cut once", t);
    await t.page.close();
  },
  async never() {
    const parts = ["Sticker", "trade-sound", "sound-extra", "ambience", "dock-marks", "ssao-attach"];
    const t = await open("Ember", parts, { always: true, storage: { "emberisle-jelly": "lite" } });
    await hostTable(t);
    await openStickers(t);
    const from = Date.now();
    // Taps, reopened trays and new boards for 25 s: none of them may ask more often than the waits allow.
    while (Date.now() - from < 25_000) {
      await t.page.locator("#chat-tab-chat").click();
      await openStickers(t);
      const gong = t.page.getByRole("button", { name: "Play sound Gong" });
      if (await gong.isEnabled()) await gong.click();
      await t.page.waitForTimeout(400);
    }
    await t.page.evaluate(() => window.__emberisle.getState().goTitle());
    await play(t);
    // Fifteen new boards in three seconds.
    for (let i = 0; i < 15; i++) {
      await dealAgain(t);
      await t.page.waitForTimeout(200);
    }
    await t.page.waitForTimeout(3000);
    const counts = Object.fromEntries(parts.map((c) => [c, t.asked[c].length]));
    check("always cut: every part was asked for, and none more than 8 times", Object.values(counts).every((n) => n >= 1 && n <= 8), counts);
    const gaps = parts.flatMap((c) => t.asked[c].slice(1).map((at, i) => at - t.asked[c][i]));
    check("always cut: never twice within 1.9 s", Math.min(...gaps) >= 1900, { shortest: Math.min(...gaps) });
    const placed = await t.page.evaluate(() => {
      const { getState } = window.__emberisle;
      const before = getState().state;
      return { screen: getState().screen, phase: before.phase, header: Boolean(document.querySelector("header")), canvas: Boolean(document.querySelector("canvas")), drawn: window.__isle.renderer.info.render.frame > 0 };
    });
    check("always cut: the table stands and the board draws", placed.screen === "play" && placed.header && placed.canvas && placed.drawn, placed);
    clean("always cut", t);
    await t.page.close();
  },
};

const only = args;
try {
  for (const [name, run] of Object.entries(cases)) {
    if (only.length && !only.includes(name)) continue;
    const at = Date.now();
    try {
      await run();
    } catch (err) {
      check(`${name}: ran to the end`, false, String(err).slice(0, 400));
    }
    console.log(`     ${name}: ${((Date.now() - at) / 1000).toFixed(1)} s`);
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
  // Gone before its folder is: a save under way would put a file back.
  if (host.exitCode === null) {
    host.kill("SIGKILL");
    await new Promise((r) => host.once("exit", r));
  }
}
if (fails.length) {
  console.log(`lost-parts-prove: ${fails.length} failed`);
  process.exit(1);
}
console.log("lost-parts-prove ok");
process.exit(0);
