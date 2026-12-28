// #3469: the largest-army flag stands out from the stronghold it flies on, in the default view of a 390x844 phone. For every
// seat colour, the rendered frame with the flag is compared with the same frame without it:
// - the pennant covers enough of the screen to be seen (not a sliver seen edge on);
// - along its edge where the stronghold is behind it, the flag's rim is 3:1 against the stronghold;
// - turned to any side, at 390x844 and 1280x720, the pennant still faces the eye enough to be seen;
// - it stays inside the board's hole (so it is shown) on every land corner, there and at 844x390, 320x568 and 1280x720.
// All seven colours are put on the one four-seat island.
// Screenshots go to test-results/army-flag-<colour>.png. Run: npm run army-flag-prove
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8132;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
mkdirSync("test-results", { recursive: true });

// The four classic seat colours and the three more a 5-6 seat table adds.
const COLOURS = ["#e23d2e", "#2d6ee8", "#f3ecd9", "#8a4fd3", "#dd6b20", "#216d3c", "#805532"];
const MIN_AREA = 60; // CSS px² inside the pennant's outline on screen
const MIN_EDGE = 12; // outline points (device px) with the stronghold behind them
const MIN_SHARE = 0.9; // of those, at 3:1
const MIN_TURNED = 30; // CSS px² inside the outline with the board turned to any side

const errors = [];
let code = 0;

// A practice island (the same one each run) with `p0`'s one stronghold on `vertex` and the army award.
async function open(w, h) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: w < 900, isMobile: w < 900, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    let a = 7;
    Math.random = () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  });
  page.on("console", (m) => m.type() === "error" && errors.push(`${w}x${h}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${w}x${h}: ${e}`));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle);
  await page.evaluate(() => {
    window.__emberisle.getState().startAi();
    window.__emberisle.setState({ runBots: () => {} });
  });
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__isle.lastState && !window.__isle.titleMode);
  return { ctx, page };
}

const push = (page, vertex, colour) =>
  page.evaluate(
    ([vid, color]) => {
      const st = structuredClone(window.__emberisle.getState().state);
      st.phase = "main";
      st.seq += 1;
      for (const e of st.edges) e.path = null;
      for (const v of st.vertices) v.building = v.id === vid ? { playerId: "p0", kind: "stronghold" } : null;
      st.players[0].color = color;
      st.largestArmy = "p0";
      window.__emberisle.setState({ state: st });
    },
    [vertex, colour],
  );

// The land corners, the one nearest the island's middle first.
const corners = (page) =>
  page.evaluate(() => {
    const st = window.__emberisle.getState().state;
    const land = (v) => v.hexes.some((h) => st.hexes.find((x) => x.id === h)?.terrain !== "sea");
    return st.vertices.filter(land).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z)).map((v) => v.id);
  });

// The flag is on `vertex`, the piece has landed and the frames have settled.
const ready = async (page, vertex) => {
  await page.waitForFunction(
    (vid) => {
      const isle = window.__isle;
      const kids = isle.awards?.group.children ?? [];
      return kids.length === 2 && kids.every((m) => m.userData.id === vid) && !isle.landings.length;
    },
    vertex,
    { timeout: 30_000 },
  );
  await page.waitForTimeout(1500);
};

// Three frames of one spot: as played, without the flag, and without the flag or its stronghold.
async function frames(page, vertex) {
  const set = (flag, piece) =>
    page.evaluate(
      ([vid, f, p]) => {
        const isle = window.__isle;
        for (const m of isle.awards.group.children) m.layers[f ? "enable" : "disable"](0);
        isle.pieces.children.find((c) => c.userData.key === `v:${vid}`).traverse((o) => o.layers[p ? "enable" : "disable"](0));
        isle.wake();
      },
      [vertex, flag, piece],
    );
  const shot = async (flag, piece) => {
    await set(flag, piece);
    await page.waitForTimeout(700);
    return (await page.screenshot()).toString("base64");
  };
  const out = [await shot(true, true), await shot(false, true), await shot(false, false)];
  await set(true, true);
  return out;
}

// The pennant's area on screen at eight turns of the board, a player's drag round it, ending back where it began.
const turned = (page) =>
  page.evaluate(async () => {
    const isle = window.__isle;
    const flag = isle.awards.group.children[1];
    const orbit = isle.orbit;
    const eye = orbit.object;
    const out = [];
    for (let turn = 1; turn <= 8; turn++) {
      eye.position.sub(orbit.target).applyAxisAngle(eye.up, Math.PI / 4).add(orbit.target);
      orbit.update();
      isle.wake();
      await new Promise((done) => setTimeout(done, 300));
      const r = isle.renderer.domElement.getBoundingClientRect();
      flag.updateMatrixWorld();
      const [a, b, c] = [0, 1, 2].map((i) => {
        const v = flag.position.clone().fromBufferAttribute(flag.geometry.getAttribute("position"), i).applyMatrix4(flag.matrixWorld).project(isle.cam());
        return [((v.x + 1) / 2) * r.width, ((1 - v.y) / 2) * r.height];
      });
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
      out.push({ degrees: turn * 45, area: Math.round(area), at: eye.position.toArray().map((n) => Math.round(n * 10) / 10) });
    }
    return out;
  });

// In the page: the pennant's outline on screen (its geometry's first triangle, the outer one), its area, and its contrast
// with the stronghold along the parts of that outline the stronghold is behind.
const measure = (page, shots) =>
  page.evaluate(async (b64) => {
    const [on, off, bare] = await Promise.all(
      b64.map(async (s) => {
        const img = new Image();
        img.src = `data:image/png;base64,${s}`;
        await img.decode();
        const g = new OffscreenCanvas(img.width, img.height).getContext("2d");
        g.drawImage(img, 0, 0);
        return g.getImageData(0, 0, img.width, img.height);
      }),
    );
    const isle = window.__isle;
    const flag = isle.awards.group.children[1];
    const r = isle.renderer.domElement.getBoundingClientRect();
    const k = devicePixelRatio;
    flag.updateMatrixWorld();
    const pts = [0, 1, 2].map((i) => {
      const v = flag.position.clone().fromBufferAttribute(flag.geometry.getAttribute("position"), i).applyMatrix4(flag.matrixWorld).project(isle.cam());
      return [(r.left + ((v.x + 1) / 2) * r.width) * k, (r.top + ((1 - v.y) / 2) * r.height) * k];
    });
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const turn = Math.sign(cross(...pts));
    const at = (x, y) => (Math.floor(y) * on.width + Math.floor(x)) * 4;
    const differs = (a, b, i) => Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 36;
    const lum = (img, i) => {
      const c = [0, 1, 2].map((j) => {
        const v = img.data[i + j] / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    let edge = 0;
    let good = 0;
    let drawn = 0;
    for (let e = 0; e < 3; e++) {
      const [a, b] = [pts[e], pts[(e + 1) % 3]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      // The unit normal that points into the triangle.
      const [nx, ny] = [(-(b[1] - a[1]) / len) * turn, ((b[0] - a[0]) / len) * turn];
      // The sharp corners are left out: two sides' rims meet there.
      for (let d = 4; d < len - 4; d++) {
        const [x, y] = [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len];
        const out = at(x - 2 * nx, y - 2 * ny);
        if (!differs(off, bare, out)) continue;
        edge++;
        const rim = [0, 1, 2, 3, 4, 5].map((n) => at(x + n * nx, y + n * ny));
        if (rim.some((i) => differs(on, off, i))) drawn++;
        if (rim.some((i) => differs(on, off, i) && ratio(lum(on, i), lum(off, out)) >= 3)) good++;
      }
    }
    return { area: Math.abs(cross(...pts)) / 2 / (k * k), edge, drawn: edge ? drawn / edge : 0, share: edge ? good / edge : 0 };
  }, shots);

try {
  const phone = await open(390, 844);
  const [middle] = await corners(phone.page);
  const results = [];
  for (const colour of COLOURS) {
    await push(phone.page, middle, colour);
    await ready(phone.page, middle);
    const shots = await frames(phone.page, middle);
    await phone.page.screenshot({ path: `test-results/army-flag-${colour.slice(1)}.png` });
    const m = await measure(phone.page, shots);
    results.push({ colour, ...m });
    console.log(`${colour}: ${m.area.toFixed(0)} px², ${m.edge} edge points on the stronghold, ${(m.share * 100).toFixed(0)}% at 3:1, ${(m.drawn * 100).toFixed(0)}% drawn`);
  }
  await phone.ctx.close();
  for (const [w, h] of [[390, 844], [1280, 720]]) {
    const { ctx, page } = await open(w, h);
    const [first] = await corners(page);
    await push(page, first, COLOURS[0]);
    await ready(page, first);
    const sides = await turned(page);
    console.log(`${w}x${h} turned: ${sides.map((t) => `${t.degrees}°=${t.area}px²`).join(" ")}`);
    console.log(JSON.stringify(sides.map((t) => t.at)));
    assert.equal(new Set(sides.map((t) => String(t.at))).size, 8, `${w}x${h}: the board did not turn`);
    assert.deepEqual(sides.filter((t) => t.area < MIN_TURNED), [], `${w}x${h}: the flag is lost with the board turned`);
    await ctx.close();
  }
  const poor = results.filter((m) => m.area < MIN_AREA || m.edge < MIN_EDGE || m.share < MIN_SHARE);
  assert.deepEqual(poor, [], `the flag does not stand out: ${JSON.stringify(poor)}`);

  for (const [w, h] of [[390, 844], [844, 390], [320, 568], [1280, 720]]) {
    const { ctx, page } = await open(w, h);
    const hidden = [];
    const all = await corners(page);
    for (const vertex of all) {
      await push(page, vertex, COLOURS[0]);
      await page.waitForFunction(
        (vid) => {
          const kids = window.__isle.awards?.group.children ?? [];
          return kids.length === 2 && kids.every((m) => m.userData.id === vid) && !window.__isle.landings.length;
        },
        vertex,
        { timeout: 30_000 },
      );
      const seen = await page.evaluate(() => {
        window.__isle.stepAwards();
        return window.__isle.awards.group.children.every((m) => m.visible);
      });
      if (!seen) hidden.push(vertex);
    }
    assert.deepEqual(hidden, [], `${w}x${h}: the flag is hidden on these corners`);
    console.log(`${w}x${h}: the flag is shown on all ${all.length} land corners`);
    await ctx.close();
  }
  assert.deepEqual(errors.filter((e) => !/favicon|ERR_CONNECTION_REFUSED|WebSocket/.test(e)), [], "console errors");
  console.log("army flag prove ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  process.exit(code);
}
