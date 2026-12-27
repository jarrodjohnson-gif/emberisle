// #2342: the whole board frees its GPU resources across new games in one tab. A player who plays practice, leaves to the
// title through Table menu > Leave table and starts again keeps one page and one renderer (IslandCanvas shows the demo
// island behind the title), so anything the board, the pieces, the award markers, the docks, the sea or the jelly layer
// forgets to dispose piles up in renderer.info. At 390x844 (touch) and 1280x720 this starts 6 practice games through the
// store, reads renderer.info.memory.geometries, .textures and renderer.info.programs.length once each game's land is
// ready, and asserts games 3 to 6 read exactly what game 2 read (game 1 may warm caches), with zero page errors.
// Run: npm run game-cycle-memory-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8243;
const GAMES = 6;
const SIZES = [
  { tag: "390x844", width: 390, height: 844, touch: true },
  { tag: "1280x720", width: 1280, height: 720, touch: false },
];

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let code = 0;
try {
  for (const v of SIZES) {
    const errors = [];
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: v.touch, isMobile: v.touch });
    const page = await ctx.newPage();
    page.on("pageerror", (e) => errors.push(`${v.tag}: ${e.message}`));
    page.on("console", (m) => { if (m.type() === "error") errors.push(`${v.tag}: ${m.text()}`); });
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle && window.__isle?.landReady, null, { timeout: 120_000 });
    const readings = [];
    for (let game = 1; game <= GAMES; game++) {
      await page.evaluate(() => window.__emberisle.getState().startAi());
      // Re-read window.__isle each time: a remount puts a new renderer there.
      await page.waitForFunction(() => {
        const s = window.__emberisle.getState();
        return s.screen === "play" && s.state && window.__isle?.landReady && window.__isle.lastState === s.state;
      }, null, { timeout: 120_000 });
      // Read only once the renderer has drawn the new board and its counts hold still: on a slow machine the board
      // uploads over several drawn frames, so a reading taken two animation frames in can land before it is drawn.
      // Wait for 3 drawn frames, then take readings 300 ms apart until two in a row match and frames were drawn
      // between them.
      const reading = await page.evaluate(async () => {
        const read = () => {
          const info = window.__isle.renderer.info;
          return { geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs?.length ?? 0, frame: info.render.frame };
        };
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const start = read().frame;
        const until = performance.now() + 60_000;
        // #2784: the sea's visitors (dolphin, turtle, whale) first draw after about 10 s of play, so on a slow machine one
        // game can read their shader programs and an earlier one not yet (19 against 21). Draw all of them now, in every game,
        // so each reading holds the full set. Shown and unculled for three drawn frames, then put back as they were.
        const shown = [];
        for (const c of Object.values(window.__isle.oceanLife.creatures)) {
          c.root.traverse((o) => shown.push([o, o.visible, o.frustumCulled]));
          shown.push([c.wake, c.wake.visible, c.wake.frustumCulled]);
        }
        for (const [o] of shown) { o.visible = true; o.frustumCulled = false; }
        const warm = read().frame;
        while (read().frame < warm + 3) {
          if (performance.now() > until) throw new Error(`renderer drew ${read().frame - warm} frames in 60 s with the sea visitors shown`);
          await wait(50);
        }
        for (const [o, visible, culled] of shown) { o.visible = visible; o.frustumCulled = culled; }
        while (read().frame < start + 3) {
          if (performance.now() > until) throw new Error(`renderer drew ${read().frame - start} frames in 60 s`);
          await wait(50);
        }
        let prev = read();
        for (;;) {
          await wait(300);
          const next = read();
          const same = next.geometries === prev.geometries && next.textures === prev.textures && next.programs === prev.programs;
          if (same && next.frame > prev.frame) {
            // #2784: two programs with the same shader source are a duplicate compile, not new work. Count them at each reading.
            const r = window.__isle.renderer, gl = r.getContext();
            const srcs = r.info.programs.map((p) => gl.getShaderSource(p.vertexShader) + "\0" + gl.getShaderSource(p.fragmentShader));
            return { geometries: next.geometries, textures: next.textures, programs: next.programs, duplicates: srcs.length - new Set(srcs).size };
          }
          if (performance.now() > until) throw new Error(`renderer counts never settled: ${JSON.stringify(prev)} then ${JSON.stringify(next)}`);
          prev = next;
        }
      });
      readings.push(reading);
      assert.equal(reading.duplicates, 0, `${v.tag} game ${game}: ${reading.duplicates} program(s) share their shader source with another`);
      console.log(`${v.tag} game ${game}: geometries ${reading.geometries}, textures ${reading.textures}, programs ${reading.programs}, duplicates ${reading.duplicates}`);
      // The app's own leave path: practice Leave table goes straight to the title.
      await page.getByRole("button", { name: "Table menu" }).click();
      await page.getByRole("dialog", { name: "Table menu" }).getByRole("button", { name: "Leave table" }).click();
      await page.waitForFunction(() => window.__emberisle.getState().screen === "title", null, { timeout: 30_000 });
    }
    for (let game = 3; game <= GAMES; game++) {
      assert.deepEqual(readings[game - 1], readings[1], `${v.tag}: game ${game} reads ${JSON.stringify(readings[game - 1])}, game 2 read ${JSON.stringify(readings[1])}`);
    }
    console.log(`ok  ${v.tag}: games 3 to ${GAMES} read the same geometries, textures and programs as game 2`);
    assert.deepEqual(errors, [], `${v.tag}: page errors`);
    console.log(`ok  ${v.tag}: zero page errors`);
    await ctx.close();
  }
  console.log("game-cycle-memory-prove: PASS");
} catch (e) {
  console.error(e.message ?? e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
