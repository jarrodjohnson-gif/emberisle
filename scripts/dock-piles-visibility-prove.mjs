// #1158: Multi-seed harbour goods visibility proof.
// Verifies that terrain features (canopies, peaks, ridges) do not occlude pier goods across seeds and token modes.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const port = Number(process.env.VITE_PORT) || 18747;
const vite = await createServer({
  server: { host: "127.0.0.1", port, strictPort: true },
  logLevel: "error",
});
await vite.listen();

// Sizes: the 1280x720 desktop plus the supported phone and Duo sizes (insets as in scripts/win-sheet-prove.mjs).
// `--sizes=a,b` runs only those tags, so CI can split the proof into legs.
// #2610-#2612: the smallest phones are held to `minimum`, the phone minimum scripts/dock-piles-prove.mjs uses (12 px), since a
// pile there is a quarter of its 1280x720 area. 568x320 is the 4-inch SE on its side: no notch, so no safe area.
const VIEWS = [
  { tag: "1280x720", width: 1280, height: 720 },
  { tag: "890x626", width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "626x890", width: 626, height: 890, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "466x678", width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { tag: "678x466", width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 }, minimum: 12 },
  { tag: "320x568", width: 320, height: 568, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 }, minimum: 12 },
  { tag: "568x320", width: 568, height: 320, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 }, minimum: 12 },
];
const only = process.argv.find((a) => a.startsWith("--sizes="))?.slice(8).split(",");
const sizes = only ? VIEWS.filter((v) => only.includes(v.tag)) : VIEWS;
assert(sizes.length > 0 && (!only || sizes.length === only.length), `--sizes must name tags from ${VIEWS.map((v) => v.tag).join(",")}`);

let browser;
const errors = [];

try {
  // #3048: this proof looks at two rendered frames per table, so only those two are painted: frame() turns the paint on for the
  // last render it waits for. Every other render still runs, without its pixels.
  browser = await chromium.launch({
    paintBoard: "switch",
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });

  mkdirSync("test-results", { recursive: true });

  for (const v of sizes) {
  const context = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: 1, reducedMotion: "reduce", hasTouch: !!v.touch, isMobile: !!v.touch });
  const page = await context.newPage();
  if (v.insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.addInitScript(() => {
    localStorage.setItem("emberisle-jelly", "full");
    localStorage.setItem("emberisle-water", "simple");
  });

  await page.goto(`http://127.0.0.1:${port}`);
  await page.waitForFunction(() => typeof window.__emberisle?.getState().startHotseat === "function");
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));

  async function testBoard(seed, numberTokens) {
    await page.evaluate(
      async ({ seed, numberTokens }) => {
        window.__paintBoard = false;
        const { createGame } = await import("/src/lib/game/board.ts");
        const s = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Dune" }], bots: 0, seed, numberTokens });
        s.phase = "main";
        s.rollOff = null;
        s.current = "p0";
        s.seq = 991;
        window.__emberisle.setState({ state: s, mode: "hotseat", localId: "p0", banner: null, coachDismissed: true });
      },
      { seed, numberTokens },
    );

    await page.waitForFunction(
      () =>
        window.__isle?.lastSeq === 991 &&
        window.__isle.shore?.group.userData.goodsPiles?.length === 9 &&
        !window.__isle.refitDue &&
        !window.__isle.glide,
      null,
      { timeout: 60000 },
    );

    await page.evaluate(() => {
      const isle = window.__isle;
      isle.shore.update = () => {};
      isle.clock.update = () => {};
      // One table after another uses this page: wrap the renderer once, not once more per table.
      if (window.__cargoFrame) return;
      const canvas = document.createElement("canvas");
      const gl = isle.renderer.domElement;
      const draw = isle.composer.render.bind(isle.composer);
      window.__cargoFrame = canvas;
      isle.composer.render = (...args) => {
        const result = draw(...args);
        if (!window.__paintBoard) return result;
        canvas.width = gl.width;
        canvas.height = gl.height;
        canvas.getContext("2d").drawImage(gl, 0, 0);
        return result;
      };
    });

    async function frame() {
      await page.evaluate(async () => {
        const isle = window.__isle;
        const start = isle.renders;
        const deadline = performance.now() + 60000;
        await new Promise((resolve, reject) => {
          const poll = () => {
            isle.wake();
            window.__paintBoard = isle.renders === start + 1;
            if (isle.renders >= start + 2) resolve();
            else if (performance.now() > deadline) reject(Error("cargo frame did not draw"));
            else requestAnimationFrame(poll);
          };
          poll();
        });
      });
    }

    await frame();

    await page.evaluate(async () => {
      const { Vector3, Matrix4 } = await import("/node_modules/three/build/three.module.js");
      const isle = window.__isle;
      const piles = isle.shore.group.userData.goodsPiles;
      const frame = window.__cargoFrame;
      window.__cargoNormal = frame.getContext("2d").getImageData(0, 0, frame.width, frame.height);
      const rows = piles.map((pile, index) => {
        const matrix = new Matrix4().fromArray(pile.frame);
        const points = [];
        for (const x of [pile.min[0], pile.max[0]])
          for (const y of [pile.min[1], pile.max[1]])
            for (const z of [pile.min[2], pile.max[2]]) {
              const p = new Vector3(x, y, z).applyMatrix4(matrix);
              points.push(isle.screenAt(p.x, p.y, p.z));
            }
        const rectangle = {
          left: Math.min(...points.map((p) => p.x)),
          right: Math.max(...points.map((p) => p.x)),
          top: Math.min(...points.map((p) => p.y)),
          bottom: Math.max(...points.map((p) => p.y)),
        };
        return { index, kind: pile.kind, rectangle };
      });
      window.__cargoRectangles = rows;
      const colors = isle.shore.group.getObjectByName("harbors").geometry.attributes.color;
      window.__cargoColors = colors.array.slice();
      for (const pile of piles)
        for (let vertex = pile.start; vertex < pile.start + pile.count; vertex++)
          colors.setXYZ(vertex, 1, 0, 1);
      colors.needsUpdate = true;
    });

    await frame();

    const pixels = await page.evaluate(() => {
      const canvas = window.__cargoFrame;
      const normal = window.__cargoNormal;
      const mask = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const ratio = canvas.width / innerWidth;
      const expected = (kind, r, g, b) =>
        kind === "timber"
          ? r > g * 1.1 && g > b * 1.1
          : kind === "clay"
            ? r > g * 1.3 && r > b * 1.6
            : kind === "wool"
              ? r > 160 && g > 150 && b > 120 && r - b < 90
              : kind === "grain"
                ? r > 120 && r > g * 1.05 && g > b * 1.15
                : kind === "ore"
                  ? Math.max(r, g, b) - Math.min(r, g, b) < 55 && b >= r * 0.85
                  : true;

      return window.__cargoRectangles.map((pile) => {
        let visible = 0;
        let coloured = 0;
        const rect = pile.rectangle;
        for (let y = Math.max(0, Math.floor(rect.top * ratio) - 1); y < Math.min(canvas.height, Math.ceil(rect.bottom * ratio) + 1); y++) {
          for (let x = Math.max(0, Math.floor(rect.left * ratio) - 1); x < Math.min(canvas.width, Math.ceil(rect.right * ratio) + 1); x++) {
            const i = (y * canvas.width + x) * 4;
            const [r, g, b] = mask.data.slice(i, i + 3);
            if (r > g + 40 && b > g + 40) {
              visible++;
              if (expected(pile.kind, ...normal.data.slice(i, i + 3))) coloured++;
            }
          }
        }
        return { index: pile.index, kind: pile.kind, visible: visible / (ratio * ratio), colour: coloured / (ratio * ratio) };
      });
    });

    await page.evaluate(() => {
      const colors = window.__isle.shore.group.getObjectByName("harbors").geometry.attributes.color;
      colors.array.set(window.__cargoColors);
      colors.needsUpdate = true;
    });

    return pixels;
  }

  // Multi-seed range sweep across both random and official token modes,
  // including the issue repro seeds (14 and 105) and all seeds that failed on main (10, 12, 13, 25, 88).
  const testCases = [
    { seed: 14, mode: "official" }, // Issue #1158 repro (grain pier)
    { seed: 105, mode: "official" }, // Issue #1158 repro (ore pier)
    { seed: 10, mode: "random" },
    { seed: 12, mode: "official" },
    { seed: 13, mode: "random" },
    { seed: 25, mode: "official" },
    { seed: 88, mode: "random" },
    { seed: 88, mode: "official" },
  ];
  for (let s = 1; s <= 6; s++) {
    testCases.push({ seed: s, mode: "random" });
    testCases.push({ seed: s, mode: "official" });
  }

  const MIN_VISIBLE_PIXELS = v.minimum ?? 20;

  console.log(`size ${v.tag}`);
  for (const { seed, mode } of testCases) {
    const piles = await testBoard(seed, mode);
    assert.equal(piles.length, 9, `seed ${seed} (${mode}): must have 9 goods piles`);
    for (const pile of piles) {
      assert(
        pile.colour >= MIN_VISIBLE_PIXELS,
        `Seed ${seed} (${mode}) pile ${pile.index} (${pile.kind}): ${pile.colour.toFixed(1)} px visible; need >= ${MIN_VISIBLE_PIXELS}`,
      );
    }
    console.log(
      `ok   ${v.tag} seed ${seed} (${mode}): all 9 piles visible (min ${Math.min(...piles.map((p) => p.colour)).toFixed(1)} px, max ${Math.max(...piles.map((p) => p.colour)).toFixed(1)} px)`,
    );
  }

  if (v.tag === "1280x720") {
    // Capture proof screenshot for Seed 14 official
    await testBoard(14, "official");
    await page.evaluate(() => { window.__paintBoard = true; });
    await page.waitForFunction((n) => { window.__isle.wake(); return window.__isle.renders > n + 1; }, await page.evaluate(() => window.__isle.renders));
    await page.screenshot({ path: "test-results/dock-piles-seed-14.png" });
  }

  assert.deepEqual(errors, []);
  console.log(`dock piles visibility ${v.tag} ok`);
  await context.close();
  }
  console.log(`dock piles visibility prove ok (${sizes.map((v) => v.tag).join(", ")})`);
} finally {
  await browser?.close();
  await vite.close();
}
