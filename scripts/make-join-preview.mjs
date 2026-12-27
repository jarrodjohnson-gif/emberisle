// #3185: the picture a chat app shows for a shared link: the real board at full detail, partway through a game the bots played.
// Run it after the board's look changes: npm run make-join-preview -- 2
// The number goes in the file name. Chat apps keep a picture for a long time, so a new one needs a new name: then change
// og:image in index.html and PREVIEW in install-prove.mjs, and delete the old file.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createAnyGame } from "../src/lib/game/expanded.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const version = process.argv[2];
assert.match(version ?? "", /^\d+$/, "give the picture's version: npm run make-join-preview -- 2");
const OUT = fileURLToPath(new URL(`../public/images/join-preview-${version}.jpg`, import.meta.url));
const [W, H] = [1200, 630];
const SEED = 3185;
const TURNS = 26;

// The rules draw from crypto: a seeded stand-in gives the same game every run.
let word = Math.imul(SEED + 1, 2654435761) >>> 0;
crypto.getRandomValues = (buf) => {
  for (let i = 0; i < buf.length; i++) {
    word ^= word << 13;
    word ^= word >>> 17;
    word ^= word << 5;
    buf[i] = word >>>= 0;
  }
  return buf;
};
let game = createAnyGame({ humans: ["A", "B", "C", "D"].map((name) => ({ name })), bots: 0, seed: SEED });
for (let steps = 0; game.turn < TURNS || game.phase !== "main"; steps++) {
  assert.ok(steps < 4000 && game.phase !== "over", `the game stopped in ${game.phase} on turn ${game.turn}`);
  const actor = game.phase === "discard" ? Object.keys(game.discardNeeded).find((id) => game.discardNeeded[id] > 0) : game.current;
  let next = applyAction(game, actor, chooseBotAction(game, actor));
  if (next.error) next = applyAction(game, actor, { type: "endTurn" });
  assert.ok(!next.error, next.error);
  game = next.state;
}

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ viewport: { width: W, height: H }, reducedMotion: "reduce", deviceScaleFactor: 2 });
  // A software GPU gets the plain ground unless it is told otherwise.
  await page.addInitScript(() => localStorage.setItem("emberisle-jelly", "full"));
  await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 2, null, { timeout: 60_000 });
  await page.evaluate((g) => window.__emberisle.getState().loadState(g, g.current, true, null), game);
  await page.addStyleTag({ content: "#root > div > :not(canvas), #root > div > :not(canvas) * { visibility: hidden !important }" });
  await page.waitForFunction(() => window.__isle.landReady && window.__isle.landStatus.quality === "full", null, { timeout: 60_000 });
  // The pieces land and the ships arrive.
  await page.waitForTimeout(10_000);
  // The title's camera, which draws soft shadows, held still over the whole island.
  await page.evaluate(() => {
    const isle = window.__isle;
    isle.setView("free");
    isle.setView = isle.setTitleMode = () => {};
    isle.controls.update = () => false;
    isle.titleMode = false;
    if (isle.ssao) isle.ssao.enabled = true;
    const [x, z] = [isle.isle.cx, isle.isle.cz + 0.35];
    const [polar, azimuth, distance] = [(46 * Math.PI) / 180, (-15 * Math.PI) / 180, 17.3];
    const cam = isle.camera;
    cam.fov = 30;
    cam.position.set(x + distance * Math.sin(polar) * Math.sin(azimuth), distance * Math.cos(polar), z + distance * Math.sin(polar) * Math.cos(azimuth));
    cam.lookAt(x, 0, z);
    cam.updateProjectionMatrix();
    isle.wake();
  });
  await page.waitForTimeout(3000);
  const big = await page.screenshot({ timeout: 120_000 });
  // Drawn at twice the size and halved, for smooth edges.
  const small = await browser.newPage();
  const jpeg = await small.evaluate(async ([src, w, h]) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: w, height: h });
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    return c.toDataURL("image/jpeg", 0.86).split(",")[1];
  }, [`data:image/png;base64,${big.toString("base64")}`, W, H]);
  const bytes = Buffer.from(jpeg, "base64");
  writeFileSync(OUT, bytes);
  console.log(`wrote ${OUT} (${bytes.length} B)`);
} finally {
  await browser.close();
  await vite.close();
}
