// The piers and boats reflect in the crystal sea (docs/design/crystal-water.md), on an upright and a sideways iPhone with the full
// Hex Jelly scenes. Pictures are read back pixel by pixel, the reflection on against off:
// - in the overhead and the diorama view it shows, only beside the piers and boats, and never on the beach or the open sea;
// - it adds no draw: it reads the picture and the depth the sea already has;
// - it is off on the title, where it would break up into stripes, on at the table, and off again back on the title.
// Run: npm run sea-reflection-prove. Port from VITE_PORT, default 8297.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const port = Number(process.env.VITE_PORT) || 8297;
const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
// How far from a pier or a moored boat its reflection may reach, in world units on the screen.
const REACH = 0.9;

const mirror = (page) => page.evaluate(() => window.__isle.sea.uMirror.value);
const built = (page) => page.waitForFunction(() => { const i = window.__isle; return i?.shore && i.landReady && i.waterPath === "crystal"; }, null, { timeout: 120_000 });
const still = (page) => page.waitForFunction(() => { const i = window.__isle; return !i.walk && !i.glide && !i.refitDue && !i.flashes.length && !i.appearance.busy(); }, null, { timeout: 60_000 });
// Plays the setup out, to the first roll.
const setUp = (page) => page.evaluate(() => {
  const G = window.__emberisle;
  for (let i = 0; i < 80; i++) {
    const s = G.getState(), p = s.state.phase;
    if (p === "setupSettle") s.pickVertex(s.highlights().vertices[0]);
    else if (p === "setupRoad") s.pickEdge(s.highlights().edges[0]);
    else break;
    const n = G.getState();
    if (n.pendingPlace) n.pendingPlace.kind === "vertex" ? n.pickVertex(n.pendingPlace.id) : n.pickEdge(n.pendingPlace.id);
  }
  return G.getState().state.phase;
});

// The held board with the reflection and without it, in this view.
const compare = (page) => page.evaluate((reach) => {
  const i = window.__isle, r = i.renderer, gl = r.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  r.setAnimationLoop(null);
  i.probe = null;
  const shot = (on) => {
    i.sea.uMirror.value = on;
    r.info.autoReset = false;
    r.info.reset();
    i.draw();
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    r.info.autoReset = true;
    return { px, calls: r.info.render.calls };
  };
  // The shadows of what holds still are kept after a few frames (frame-share.ts); until then the draws a frame makes vary.
  for (let n = 0; n < 12; n++) shot(0);
  const off = shot(0), again = shot(0), on = shot(1), dpr = W / r.domElement.clientWidth;
  // Where the piers and the moored boats stand: a sample of the piers' own corners, and each boat's middle.
  const piers = i.shore.group.getObjectByName("harbors"), at = piers.geometry.getAttribute("position"), spots = [];
  const add = (p) => { const s = i.screenAt(p.x, p.y, p.z); spots.push({ x: s.x * dpr, y: H - s.y * dpr, unit: i.pxPerUnit(p.x, p.y, p.z) * dpr }); };
  for (let n = 0; n < at.count; n += 40) add(i.camera.position.clone().fromBufferAttribute(at, n).applyMatrix4(piers.matrixWorld));
  i.shore.group.traverse((o) => { if (o.userData.rest) add(o.getWorldPosition(i.camera.position.clone())); });
  let lit = 0, noise = 0, far = 0;
  for (let k = 0; k < on.px.length; k += 4) {
    if (again.px[k] !== off.px[k]) noise++;
    if (Math.max(Math.abs(on.px[k] - off.px[k]), Math.abs(on.px[k + 1] - off.px[k + 1]), Math.abs(on.px[k + 2] - off.px[k + 2])) < 6) continue;
    lit++;
    const x = (k / 4) % W + 0.5, y = Math.floor(k / 4 / W) + 0.5;
    far = Math.max(far, spots.reduce((d, l) => Math.min(d, Math.hypot(x - l.x, y - l.y) / l.unit), Infinity));
  }
  r.setAnimationLoop(i.tick);
  return { view: i.view, lit, noise, far, near: far <= reach, more: on.calls - off.calls };
}, REACH);
// The table's own view switch.
const look = async (page, view) => {
  await page.evaluate((v) => window.__emberisle.getState().setViewChoice(v), view);
  await page.waitForFunction((v) => window.__isle.view === v && window.__isle.fit, view, { timeout: 30_000 });
  await still(page);
};

try {
  for (const [name, viewport] of [["upright", { width: 440, height: 956 }], ["sideways", { width: 956, height: 440 }]]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
    await context.addInitScript(() => { localStorage.setItem("emberisle-water", "crystal"); localStorage.setItem("emberisle-jelly", "full"); });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`http://127.0.0.1:${port}`);
    await page.waitForFunction(() => window.__isle?.waterPath === "crystal", null, { timeout: 60_000 });
    assert.equal(await mirror(page), 0, `${name}: no reflection on the title`);
    await page.getByRole("button", { name: "Pass and play", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().state && window.__emberisle.getState().screen === "play");
    await built(page);
    await page.evaluate(() => { const G = window.__emberisle; while (G.getState().state.phase === "rollOff") G.getState().dispatch({ type: "roll" }); });
    assert.equal(await setUp(page), "roll", `${name}: the table is past the setup`);
    await still(page);
    assert.equal(await mirror(page), 1, `${name}: the reflection is on at the table`);
    for (const view of ["overhead", "diorama"]) {
      await look(page, view);
      const c = await compare(page);
      assert.equal(c.view, view);
      assert.equal(c.noise, 0, `${name} ${view}: a held board draws the same picture twice`);
      assert.ok(c.lit > 100, `${name} ${view}: the reflection shows (${c.lit} pixels)`);
      assert.ok(c.near, `${name} ${view}: only beside the piers and boats (${c.far.toFixed(2)} units from one, at most ${REACH})`);
      assert.equal(c.more, 0, `${name} ${view}: no draw is added (${c.more})`);
      console.log(`ok   ${name} ${view}: ${c.lit} pixels change, at most ${c.far.toFixed(2)} units from one, and no draw is added`);
    }
    if (name === "upright") {
      await page.evaluate(() => window.__isle.setTitleMode(true));
      assert.equal(await mirror(page), 0, "off again on the title");
      console.log("ok   off on the title, on at the table, off again back on the title");
    }
    await context.close();
  }
  assert.deepEqual(errors, [], "no page errors");
  console.log("sea-reflection-prove: all checks passed");
} finally {
  await browser.close();
  await vite.close();
}
