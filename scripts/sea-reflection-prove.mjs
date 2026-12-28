// #3538: the piers and boats reflect in the crystal sea (docs/design/crystal-water.md), on an upright and a sideways iPhone with
// the full Hex Jelly scenes. Pictures are read back pixel by pixel, the reflection on against off:
// - in the overhead and the diorama view it shows, only beside the piers and boats, and never on the beach or the open sea;
// - the rule against second copies, measured apart from it with the piers out of the sea's reach, leaves the rest of the sea alone;
// - it adds no draw: it reads the picture and the depth the sea already has;
// - the sea's visitors come and go on a clock of their own, so they are left out of that; a whale put there on purpose loses
//   most of the pale second copy the bent light drew below it, and nothing changes but beside it, the piers and the boats, on held waves;
// - every pier is looked at, on the six player island too, which has the most;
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
// A pixel counts as seen to change from this many of 255 levels. For the reach any change counts, however faint.
const SEEN = 16;
// The rule against second copies holds on the whole sea. On some islands a rock or the cliff's foot stands in the shallows and
// loses a pixel of its copy: 2 at most in 252 pictures of 21 islands. This many may change away from the piers, boats and whale.
const STRAY = 8;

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
const compare = (page, whale = false) => page.evaluate(([reach, SEEN, whale]) => {
  const i = window.__isle, r = i.renderer, gl = r.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  r.setAnimationLoop(null);
  i.probe = null;
  const life = i.oceanLife;
  life.group.visible = whale;
  if (whale) {
    // Behind the island, halfway through its visit, on the same waves each time.
    i.sea.uTime.value = 10;
    life.surface = (x, z) => i.crystal.swell(x, z, 10).y;
    life.reset("sea-reflection");
    life.begin("whale", { angle: -Math.PI / 2 - 0.4, arc: 0.32, direction: 1 });
    life.active.age = life.active.duration / 2;
    life.pose(life.active);
    life.group.updateMatrixWorld(true);
  }
  // `piers` false: the piers are out of the sea's reach, so nothing is reflected and only the rule against second copies is left.
  const ends = i.sea.uPier.value, away = ends.map((p) => p.clone().set(1e4, 1e4));
  const shot = (on, piers = true) => {
    i.sea.uMirror.value = on;
    i.sea.uPier.value = piers ? ends : away;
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
  const off = shot(0), again = shot(0), bare = shot(1, false), on = shot(1), dpr = W / r.domElement.clientWidth;
  // Where the piers and the moored boats stand: a sample of the corners of all that is drawn there.
  const spots = [], v = i.camera.position.clone();
  const add = (o) => {
    const at = o.geometry?.getAttribute("position");
    for (let n = 0; at && n < at.count; n += 40) {
      v.fromBufferAttribute(at, n).applyMatrix4(o.matrixWorld);
      const s = i.screenAt(v.x, v.y, v.z);
      spots.push({ x: s.x * dpr, y: H - s.y * dpr, unit: i.pxPerUnit(v.x, v.y, v.z) * dpr });
    }
  };
  i.shore.group.traverse((o) => { if (o.name === "harbors") add(o); else if (o.userData.rest) o.traverse(add); });
  const ashore = spots.length;
  if (whale) life.creatures.whale.root.traverse(add);
  const change = (a, b, k) => Math.max(Math.abs(a.px[k] - b.px[k]), Math.abs(a.px[k + 1] - b.px[k + 1]), Math.abs(a.px[k + 2] - b.px[k + 2]));
  // The spot nearest to a pixel, and how far off it is.
  const nearest = (k) => {
    const x = (k / 4) % W + 0.5, y = Math.floor(k / 4 / W) + 0.5;
    let d = Infinity, whose = 0;
    spots.forEach((l, n) => { const to = Math.hypot(x - l.x, y - l.y) / l.unit; if (to < d) { d = to; whose = n; } });
    return { d, whale: whose >= ashore, at: [Math.round(x), Math.round(H - y)] };
  };
  let lit = 0, noise = 0, far = 0, at = null, by = 0, copy = 0;
  const stray = [];
  for (let k = 0; k < on.px.length; k += 4) {
    if (again.px[k] !== off.px[k]) noise++;
    if (change(on, off, k) >= SEEN) lit++;
    // The reflection alone, down to the faintest change.
    if (change(on, bare, k)) { const n = nearest(k); if (n.d > far) { far = n.d; at = n.at; } }
    // The rule against second copies alone.
    if (change(bare, off, k) < SEEN) continue;
    const n = nearest(k);
    // Beside the whale: its copy is paler than the sea, so losing it makes the pixel darker.
    if (n.whale) { by++; if (bare.px[k] + bare.px[k + 1] + bare.px[k + 2] < off.px[k] + off.px[k + 1] + off.px[k + 2]) copy++; }
    if (n.d > reach) stray.push(n.at);
  }
  life.reset("sea-reflection");
  life.group.visible = true;
  r.setAnimationLoop(i.tick);
  return { by, copy, stray, seed: i.lastState.seed, view: i.view, lit, noise, far, at, spots: spots.length, near: far <= reach, more: on.calls - off.calls };
}, [REACH, SEEN, whale]);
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
      assert.ok(c.near, `${name} ${view}: only beside the piers and boats (${c.far.toFixed(2)} units from one at ${c.at}, at most ${REACH}, island ${c.seed})`);
      assert.ok(c.stray.length <= STRAY, `${name} ${view}: the rest of the sea is left alone (${c.stray.length} pixels, first at ${c.stray[0]}, at most ${STRAY}, island ${c.seed})`);
      assert.equal(c.more, 0, `${name} ${view}: no draw is added (${c.more})`);
      console.log(`ok   ${name} ${view}: ${c.lit} pixels change, the reflection at most ${c.far.toFixed(2)} units from one, ${c.stray.length} stray, and no draw is added`);
    }
    if (name === "upright") {
      const w = await compare(page, true);
      assert.equal(w.noise, 0, "whale: a held board draws the same picture twice");
      assert.ok(w.near, `whale: only beside the piers and boats (${w.far.toFixed(2)} units from one at ${w.at}, at most ${REACH}, island ${w.seed})`);
      assert.ok(w.stray.length <= STRAY, `whale: the rest of the sea is left alone (${w.stray.length} pixels, first at ${w.stray[0]}, at most ${STRAY}, island ${w.seed})`);
      assert.ok(w.copy > 100 && w.copy > 0.9 * w.by, `whale: its pale second copy fades (${w.copy} of ${w.by} changed pixels beside it, island ${w.seed})`);
      console.log(`ok   whale: its second copy fades in ${w.copy} of ${w.by} pixels, ${w.stray.length} stray`);
      await page.evaluate(() => { window.__was = window.__isle.shore; window.__emberisle.getState().startHotseat(6); });
      await page.waitForFunction(() => { const i = window.__isle; return i.shore && i.shore !== window.__was && i.landReady; }, null, { timeout: 60_000 });
      const six = await page.evaluate(() => {
        const i = window.__isle;
        return { docks: i.docks.length, missed: i.docks.filter((d) => !i.sea.uPier.value.some((p) => Math.hypot(p.x - d.cx, p.y - d.cz) < 1)).length };
      });
      assert.deepEqual(six, { docks: 11, missed: 0 }, "six players: every pier of the bigger island is looked at");
      console.log(`ok   six players: all ${six.docks} piers are looked at`);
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
