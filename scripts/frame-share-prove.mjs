// #3313: a frame draws the solid scene once and keeps the shadows of what holds still, and the picture is the one a
// frame drawn the old way gives. An upright phone table on the crystal sea with the full Hex Jelly scenes, the loop
// stopped, each moment drawn both ways (`share.on`) and read back pixel by pixel.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const port = Number(process.env.VITE_PORT || 8291);
const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
// The issue's limit for an idle frame on the upright phone table. Drawn the old way it is about 1.2 million.
const TRIS = 600_000;
// Where the sea and a boat are exactly as deep in a pixel, the one drawn later shows, and the sea is now drawn after the
// boats. At about one held moment in six that is one pixel (3 bytes); a fault here is thousands of bytes.
const TIE = 12;
try {
  const context = await browser.newContext({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
  await context.addInitScript(() => {
    localStorage.setItem("emberisle-water", "crystal");
    localStorage.setItem("emberisle-jelly", "full");
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}`);
  await page.getByRole("button", { name: "Pass and play", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__emberisle.getState().screen === "play");
  // Through setup to the first roll: what a waiting player's table shows.
  const phase = await page.evaluate(() => {
    const G = window.__emberisle;
    for (let i = 0; i < 60; i++) {
      const s = G.getState(), p = s.state.phase;
      if (p === "rollOff") s.dispatch({ type: "roll" });
      else if (p === "setupSettle") s.pickVertex(s.highlights().vertices[0]);
      else if (p === "setupRoad") s.pickEdge(s.highlights().edges[0]);
      else break;
      const n = G.getState();
      if (n.pendingPlace) n.pendingPlace.kind === "vertex" ? n.pickVertex(n.pendingPlace.id) : n.pickEdge(n.pendingPlace.id);
    }
    return G.getState().state.phase;
  });
  assert.equal(phase, "roll", "the table is past setup");
  await page.waitForFunction(() => { const i = window.__isle; return i?.lastState && i.appearance && i.shore && i.ssao && i.landReady && i.waterPath === "crystal" && !i.lite; }, null, { timeout: 180_000 });
  await page.waitForFunction(() => { const i = window.__isle; return i.busyUntil < performance.now() && !i.walk && !i.glide && !i.refitDue && !i.appearance.busy(); }, null, { timeout: 120_000 });

  const r = await page.evaluate(async () => {
    const i = window.__isle, gl = i.renderer.getContext(), S = i.share, info = i.renderer.info;
    i.renderer.setAnimationLoop(null);
    await new Promise((done) => setTimeout(done, 200));
    info.autoReset = false;
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    // One frame, drawn the new way or the old, read back; with its triangles and what the frame did.
    const shot = (on) => {
      S.on = on;
      info.reset();
      i.draw();
      const px = new Uint8Array(W * H * 4);
      gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return { px, tris: info.render.triangles, calls: info.render.calls, ...S.last };
    };
    const differ = (a, b) => { let n = 0; for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) n++; return n; };
    const out = { W, H, held: [], moving: [] };
    shot(false);
    const old = shot(false);
    out.old = { tris: old.tris, calls: old.calls, shared: old.shared, shadow: old.shadow };
    out.blank = old.px.every((v, k) => v === old.px[k % 4]);
    out.again = differ(old.px, shot(false).px);
    // A held moment: twelve frames the new way, each against the old one.
    const rebuilt0 = S.rebuilt;
    let first = null;
    for (let k = 0; k < 12; k++) {
      const f = shot(true);
      first ??= f.px;
      out.held.push({ bytes: differ(old.px, f.px), drift: differ(first, f.px), tris: f.tris, calls: f.calls, shared: f.shared, shadow: f.shadow });
    }
    out.rebuiltHeld = S.rebuilt - rebuilt0;
    // A still caster moves: its shadow follows in that frame, and its kept depths are drawn again.
    // One whose shadow shows (a placed piece): without it the old way's picture changes.
    const caster = S.casters.filter((o) => S.seen.get(o).still && !o.isBatchedMesh && !o.isInstancedMesh && o.matrixAutoUpdate).reverse().slice(0, 16).find((o) => {
      o.castShadow = false;
      const bare = shot(false);
      o.castShadow = true;
      return differ(old.px, bare.px) > 500;
    });
    out.caster = !!caster;
    if (caster) {
      caster.position.x += 0.6;
      const before = S.rebuilt, f = shot(true), plain = shot(false);
      out.nudged = { bytes: differ(plain.px, f.px), moved: differ(old.px, plain.px), shadow: f.shadow, rebuilt: S.rebuilt - before };
      caster.position.x -= 0.6;
      for (let k = 0; k < 9; k++) shot(true);
      out.back = differ(old.px, shot(true).px);
    }
    // Moving moments: steps of the live clock (the boats ride the swell), each drawn both ways.
    const draw = i.draw;
    for (let k = 0; k < 12; k++) {
      await new Promise((done) => setTimeout(done, 120));
      i.draw = () => {};
      i.lastFrame = -1e9;
      i.dropFence();
      i.tick();
      delete i.draw;
      if (i.draw !== draw) i.draw = draw;
      const f = shot(true), plain = shot(false);
      out.moving.push({ bytes: differ(plain.px, f.px), stepped: differ(old.px, plain.px), tris: f.tris, old: plain.tris, shared: f.shared, shadow: f.shadow });
    }
    // While the probe times frames (held here before its first counted one), a frame is drawn the old way: what the
    // probe decides may end the sharing, so it must not time the cheaper frame.
    i.probe = { stage: "crystal", frames: -1e9, ms: 0 };
    const probed = shot(true);
    out.probe = { bytes: differ(shot(false).px, probed.px), shared: probed.shared, tris: probed.tris, held: i.probe?.frames < 0 };
    i.probe = null;
    out.afterProbe = shot(true).shared;
    // The composer's target multisampled (#3289 does this on fast phones): a copy into it is not allowed, so the
    // frame is drawn the old way.
    const targets = [i.composer.renderTarget1, i.composer.renderTarget2];
    for (const t of targets) { t.samples = 4; t.dispose(); }
    shot(false);
    const smoothOld = shot(false), smooth = shot(true);
    out.smooth = { bytes: differ(smoothOld.px, smooth.px), shared: smooth.shared, tris: smooth.tris };
    for (const t of targets) { t.samples = 0; t.dispose(); }
    // three makes each of the composer's two targets anew on the frame that first draws into it.
    shot(true);
    shot(true);
    out.sharedAgain = shot(true).shared;
    // #3289's own probe, on a GPU it takes for a real one: its last timed frame is drawn the old way, 15 ms frames
    // end in a multisampled target (drawn the old way from then on, same picture), 20 ms frames in a shared scene.
    const real = (ms) => {
      i.software = false;
      i.crispMs = null;
      i.probe = { stage: "crystal", frames: 100003, ms: ms * 1e5 };
      const last = shot(true);
      shot(true);
      shot(false);
      const plain = shot(false), f = shot(true);
      const r = { ended: !i.probe, crispMs: i.crispMs, last: last.shared, samples: i.composer.renderTarget1.samples, ratio: i.renderer.getPixelRatio(), shared: f.shared, tris: f.tris, bytes: differ(plain.px, f.px), size: plain.px.length === old.px.length };
      i.software = true;
      i.crispMs = null;
      i.applyWater();
      return r;
    };
    out.real15 = real(15);
    shot(true);
    shot(true);
    out.real20 = real(20);
    shot(true);
    out.afterReal = shot(true).shared;
    // The simple sea has no under pass: nothing to share, the shadows are still kept.
    window.__emberisle.getState().setWaterChoice("simple");
    await new Promise((done) => setTimeout(done, 300));
    i.renderer.setAnimationLoop(null);
    shot(false);
    const simpleOld = shot(false);
    out.simple = [];
    for (let k = 0; k < 10; k++) { const f = shot(true); out.simple.push({ bytes: differ(simpleOld.px, f.px), tris: f.tris, shared: f.shared, shadow: f.shadow }); }
    out.simpleOld = simpleOld.tris;
    out.water = i.waterPath;
    out.err = gl.getError();
    // Off leaves nothing behind: every caster casts, the camera sees layer 0, the pass clears.
    out.left = { cast: S.casters.every((o) => o.castShadow), mask: i.cam().layers.mask, clear: i.renderPass.clear, auto: i.renderer.shadowMap.autoUpdate };
    return out;
  });

  const last = (list) => list[list.length - 1];
  assert.equal(r.blank, false, "the board is drawn");
  assert.equal(r.again, 0, "two frames drawn the old way at a held moment are the same picture");
  assert.ok(r.old.tris > TRIS && !r.old.shared && r.old.shadow === "full", `the old way draws the scene twice and every shadow (${r.old.tris} triangles)`);
  for (const [k, f] of r.held.entries()) {
    assert.ok(f.bytes <= TIE, `held frame ${k}: the picture is the old one (${f.bytes} bytes differ, shadows ${f.shadow})`);
    assert.equal(f.drift, 0, `held frame ${k}: the same picture as held frame 0, whatever the shadow pass did (${f.shadow})`);
    assert.ok(f.shared, `held frame ${k}: the solid scene is drawn once`);
  }
  assert.equal(last(r.held).shadow, "kept", "nothing moves: no shadow is drawn");
  assert.ok(last(r.held).tris <= TRIS, `an idle frame draws at most ${TRIS} triangles (${last(r.held).tris}, old way ${r.old.tris})`);
  assert.ok(last(r.held).calls < r.old.calls * 0.6, `an idle frame makes far fewer draw calls (${last(r.held).calls}, old way ${r.old.calls})`);
  assert.ok(r.held.some((f) => f.shadow === "rebuilt") && r.rebuiltHeld <= 4, `the still depths are drawn a few times while things come to rest, not every frame (${r.rebuiltHeld})`);
  assert.ok(r.caster, "a still caster to move");
  assert.ok(r.nudged.moved > 1000, `moving a caster changes the picture (${r.nudged.moved} bytes)`);
  assert.ok(r.nudged.bytes <= TIE, "the moved caster's shadow is the old way's in the same frame");
  assert.deepEqual([r.nudged.shadow, r.nudged.rebuilt], ["rebuilt", 1], "a still caster that moves has the kept depths drawn again");
  assert.ok(r.back <= TIE, "put back and at rest, the picture is the first one again");
  for (const [k, f] of r.moving.entries()) {
    // Where the sea and a solid thing are exactly equally deep, the later drawn shows: a handful of pixels on a waterline.
    assert.ok(f.bytes <= 64, `moving frame ${k}: the picture is the old one (${f.bytes} bytes of ${r.W * r.H * 4} differ)`);
    assert.ok(f.shared, `moving frame ${k}: the solid scene is drawn once`);
    if (k > 0) assert.equal(f.shadow, "movers", `moving frame ${k}: only what moves is drawn into the shadow map (${f.shadow})`);
    if (k > 0) assert.ok(f.tris <= TRIS, `moving frame ${k}: at most ${TRIS} triangles (${f.tris}, old way ${f.old})`);
  }
  assert.ok(r.moving.some((f) => f.stepped > 1000), "the clock moved the picture between the moving frames");
  assert.ok(r.probe.held && !r.probe.shared && r.probe.tris > TRIS, `while the probe runs the solid scene is drawn twice, as the frames after it may be (${r.probe.tris} triangles)`);
  assert.equal(r.probe.bytes, 0, "a probe frame is the old picture");
  assert.equal(r.afterProbe, true, "after the probe the scene is shared again");
  assert.deepEqual([r.smooth.shared, r.smooth.bytes], [false, 0], "a multisampled target is drawn the old way, same picture");
  assert.equal(r.sharedAgain, true, "without samples the scene is shared again");
  assert.deepEqual([r.real15.ended, r.real15.crispMs, r.real15.last, r.real15.ratio, r.real15.size], [true, 15, false, 2, true], `the probe's last timed frame is drawn the old way (${JSON.stringify(r.real15)})`);
  assert.deepEqual([r.real15.samples, r.real15.shared, r.real15.bytes], [4, false, 0], `15 ms frames: 4 samples, drawn the old way, same picture (${JSON.stringify(r.real15)})`);
  assert.deepEqual([r.real20.ended, r.real20.crispMs, r.real20.last, r.real20.samples, r.real20.shared, r.real20.bytes <= TIE], [true, 20, false, 0, true, true], `20 ms frames: no samples, the scene shared, same picture (${JSON.stringify(r.real20)})`);
  assert.ok(r.real20.tris <= TRIS, `20 ms frames: an idle frame is at most ${TRIS} triangles (${r.real20.tris})`);
  assert.equal(r.afterReal, true, "back on the software GPU the scene is shared again");
  assert.equal(r.water, "simple", "the simple sea is on");
  for (const [k, f] of r.simple.entries()) assert.deepEqual([f.bytes, f.shared], [0, false], `simple sea frame ${k}: the old picture, nothing shared`);
  assert.equal(last(r.simple).shadow, "kept", "simple sea: no shadow is drawn while nothing moves");
  assert.ok(last(r.simple).tris < r.simpleOld * 0.7, `simple sea: an idle frame draws fewer triangles (${last(r.simple).tris}, old way ${r.simpleOld})`);
  assert.equal(r.err, 0, "no WebGL error");
  assert.deepEqual(r.left, { cast: true, mask: 1, clear: true, auto: true }, "a frame leaves the scene as it found it");
  assert.deepEqual(errors, [], "zero browser errors");
  console.log(`frame-share-prove: idle frame ${last(r.held).tris} triangles and ${last(r.held).calls} draw calls (old way ${r.old.tris} and ${r.old.calls}); moving frame ${last(r.moving).tris} (old way ${last(r.moving).old}); most bytes that differ on a held frame ${Math.max(...r.held.map((f) => f.bytes))}, on a moving frame ${Math.max(...r.moving.map((f) => f.bytes))} of ${r.W * r.H * 4}; simple sea ${last(r.simple).tris} (old way ${r.simpleOld})`);
  console.log("frame-share-prove: all checks passed");
} finally {
  await browser.close();
  await vite.close();
}
