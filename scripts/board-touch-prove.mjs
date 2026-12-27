// #667: board touch sounds. At 440x956 (touch, a practice game), a plain tap on a hex that places nothing plays that
// terrain's clip once, at 1 (#1073); only a Pasture hex plays the sheep baa (tap_pasture.mp3).
//  - each terrain on the board plays its own clip, once, and only Pasture plays tap_pasture;
//  - rapid taps are one sound per 400 ms;
//  - a tap on open water plays plop (#1543);
//  - a one-finger drag, a two-finger pan and a pinch (on hexes or water) play nothing;
//  - during setup (legal marks showing) and with a build armed, a tap on a Pasture hex plays nothing;
//  - muted, a tap plays nothing;
//  - a corner's touch reach grows only where its own pick volume is tiny, at 568x320 (#2782).
// HTMLMediaElement.play is stubbed to record { file, volume }. Run: npm run board-touch-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8167;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  paintBoard: false,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const ok = (what) => console.log(`ok ${what}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CLIP = { wool: "tap_pasture.mp3", timber: "tap_forest.wav", clay: "tap_hills.wav", grain: "tap_fields.wav", ore: "tap_mountains.wav", waste: "tap_waste.wav" };

const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true });
await ctx.addInitScript(() => {
  localStorage.setItem("emberisle-water", "simple");
  window.__plays = [];
  const later = window.setTimeout;
  window.__pendingPumps = 0;
  const pumps = new WeakMap();
  window.setTimeout = function (callback, ms, ...args) {
    if (typeof callback !== "function" || callback.name !== "pump") return later.call(this, callback, ms, ...args);
    let pump = pumps.get(callback);
    if (!pump) {
      pump = {};
      pump.fire = function (...firedArgs) {
        try { return callback.apply(this, firedArgs); }
        finally { window.__pendingPumps--; }
      };
      pumps.set(callback, pump);
    }
    window.__pendingPumps++;
    try { return later.call(this, pump.fire, ms, ...args); }
    catch (failure) { window.__pendingPumps--; throw failure; }
  };
  HTMLMediaElement.prototype.pause = function () {};
  HTMLMediaElement.prototype.play = function () {
    window.__plays.push({ file: new URL(this.src).pathname.replace("/audio/", ""), volume: this.volume });
    return Promise.resolve();
  };
});
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
// The in-page pointer events of the rapid-tap step are not real pointers, so the orbit controls cannot capture them.
const synthetic = (t) => /setPointerCapture/.test(t);
page.on("console", (m) => m.type() === "error" && !synthetic(m.text()) && errors.push(m.text()));
page.on("pageerror", (e) => !synthetic(String(e)) && errors.push(String(e)));
const frames = (n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);
const settle = async () => {
  await page.waitForFunction(() => !window.__isle.refitDue && !window.__isle.glide, null, { timeout: STEP_MS });
  await frames(3);
};
const plays = () => page.evaluate(() => window.__plays.map((p) => p.file));
// Sounds are paced 150 ms apart, up to 8 queued, so a bot's last clip can start after the move it belongs to.
// Wait until sound queue pumps have drained and no new clip has played for at least 400 ms.
const clear = async () => {
  await page.waitForFunction((quietMs) => {
    const n = window.__plays.length, now = performance.now();
    if (window.__quietN !== n) { window.__quietN = n; window.__quietAt = now; }
    return (window.__pendingPumps ?? 0) === 0 && now - (window.__quietAt ?? now) >= quietMs;
  }, 400, { timeout: 10000 });
  await page.evaluate(() => { window.__plays.length = 0; });
};
const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: STEP_MS });
// A hex's screen point, if the point is on the canvas and hit-tests to nothing else on the page.
const spot = (id) => page.evaluate((id) => {
  const p = window.__isle.screenOf(id);
  if (!p) return null;
  return document.elementFromPoint(p.x, p.y) === document.querySelector("canvas") ? p : null;
}, id);
const hexesOf = (terrain) => page.evaluate((t) => window.__emberisle.getState().state.hexes.filter((h) => h.terrain === t).map((h) => h.id), terrain);
async function tapHex(terrain) {
  for (const id of await hexesOf(terrain)) {
    const p = await spot(id);
    if (!p) continue;
    await page.touchscreen.tap(p.x, p.y);
    return id;
  }
  return null;
}
const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts });
async function drag(pts0, dx, dy, steps = 8) {
  const at = (k) => pts0.map((p, i) => ({ x: p.x + (dx * k) / steps, y: p.y + (dy * k) / steps, id: i + 1 }));
  await touch("touchStart", at(0));
  for (let k = 1; k <= steps; k++) { await touch("touchMove", at(k)); await frames(1); }
  await touch("touchEnd", []);
  await frames(2);
}
// Wait for the expected sound (up to 5 s), then 300 ms more so a second, wrong sound would also be seen (#2313).
// `floorMs` keeps the old fixed sleep as a minimum, so the view has settled before the next tap as it did before.
const awaitPlay = async (file, count = 1, floorMs = 300) => {
  const start = Date.now();
  const end = start + 5000;
  while (Date.now() < end && (await plays()).filter((f) => f === file).length < count) await sleep(50);
  await sleep(300);
  await sleep(Math.max(0, floorMs - (Date.now() - start)));
};
const sheep = async () => (await plays()).filter((f) => f === "tap_pasture.mp3").length;

await page.goto(`http://127.0.0.1:${PORT}/`);
await until(() => window.__isle?.renders > 0);
await page.getByRole("button", { name: "Play with bots", exact: true }).click();
await until(() => window.__emberisle.getState().state?.phase === "rollOff");
await page.keyboard.press("Shift");
const roll = page.getByRole("button", { name: "Roll", exact: true });
while ((await page.evaluate(() => window.__emberisle.getState().state.phase)) === "rollOff") {
  if (await roll.isVisible()) await roll.click();
  await sleep(200);
}
await until(() => { const s = window.__emberisle.getState(); return s.state.phase === "setupSettle" && s.state.current === s.localId; });
await settle();

// Setup: legal corners are showing, so a tap on a Pasture hex is aimed at a placement and plays nothing.
await clear();
assert.ok(await tapHex("wool"), "a Pasture hex is on the board and reachable");
await sleep(600);
assert.deepEqual(await plays(), [], "setup: a tap on a Pasture hex plays nothing");
ok("setup (placement marks showing): a Pasture tap is silent");

// Play the rest of setup through the store until it is this seat's roll.
for (;;) {
  const s = await page.evaluate(() => { const g = window.__emberisle.getState(); return { phase: g.state.phase, mine: g.state.current === g.localId }; });
  if (s.phase === "roll" && s.mine) break;
  if (s.mine && s.phase === "setupSettle") await page.evaluate(() => { const g = window.__emberisle.getState(); g.pickVertex(g.highlights().vertices[0]); });
  else if (s.mine && s.phase === "setupRoad") await page.evaluate(() => { const g = window.__emberisle.getState(); g.pickEdge(g.highlights().edges[0]); });
  await sleep(150);
}
await page.evaluate(() => window.__isle.remeasure());
await settle();
const marks = await page.evaluate(() => { const h = window.__emberisle.getState().highlights(); return h.hexes.length + h.vertices.length + h.edges.length; });
assert.equal(marks, 0, "nothing is legal at the roll");

// Each terrain plays its own clip once, at 1; only Pasture baas.
let sheepTaps = 0;
for (const terrain of Object.keys(CLIP)) {
  if (!(await hexesOf(terrain)).length) continue;
  await clear();
  const id = await tapHex(terrain);
  assert.ok(id, `${terrain}: one of its hexes is clear of the controls, so it was tapped`);
  if (!id) continue;
  await awaitPlay(CLIP[terrain], 1, 500);
  const got = await page.evaluate(() => window.__plays);
  assert.deepEqual(got.map((p) => p.file), [CLIP[terrain]], `${terrain}: its clip, once`);
  assert.equal(got[0].volume, 1, `${terrain}: at 1`);
  if (terrain === "wool") sheepTaps++;
  ok(`${terrain} hex ${id}: ${CLIP[terrain]} once at 1${terrain === "wool" ? "" : ", no sheep"}`);
  await settle();
}
assert.equal(sheepTaps, 1, "the Pasture tap was proven");

// Rapid taps: one sound per 400 ms. Raw touches on four different hexes, back to back, with no waiting between them
// (two taps in one spot would be a double tap, which snaps the view home instead).
const rapid = [];
for (const t of ["wool", "timber", "clay", "grain"]) for (const id of await hexesOf(t)) { const p = await spot(id); if (p) { rapid.push(p); break; } }
assert.equal(rapid.length, 4, "four hexes to tap");
await clear();
// In-page pointer events: a CDP touch round trip is slower than the gap under software GL.
const span = await page.evaluate((pts) => {
  const c = document.querySelector("canvas");
  const t0 = performance.now();
  pts.forEach((p, i) => {
    const init = { pointerId: 50 + i, pointerType: "touch", isPrimary: true, button: 0, clientX: p.x, clientY: p.y, bubbles: true };
    c.dispatchEvent(new PointerEvent("pointerdown", init));
    c.dispatchEvent(new PointerEvent("pointerup", init));
  });
  return performance.now() - t0;
}, rapid);
assert.ok(span < 350, `the four taps took ${Math.round(span)} ms, inside the 400 ms gap`);
await awaitPlay("tap_pasture.mp3");
assert.deepEqual(await plays(), ["tap_pasture.mp3"], "four Pasture taps inside 400 ms are one sound, the first");
await sleep(500);
await settle();
await tapHex("wool");
await awaitPlay("tap_pasture.mp3", 2);
assert.equal(await sheep(), 2, "a tap after the gap baas again");
await clear();
await page.evaluate(async () => { const { play } = await import("/src/lib/sound.ts"); for (let i = 0; i < 4; i++) play("sb_plump_sheep"); });
await awaitPlay("sb_plump_sheep.mp3");
assert.deepEqual(await plays(), ["sb_plump_sheep.mp3"], "four taps inside 400 ms are one sound, the first");
ok(`rapid taps: four in ${Math.round(span)} ms are one sound; the next after the gap baas again`);

// A drag that starts on a Pasture hex, a two-finger pan and a pinch play nothing.
await sleep(500);
await settle();
await clear();
let woolSpot = null;
for (const id of await hexesOf("wool")) woolSpot ??= await spot(id);
assert.ok(woolSpot, "a Pasture hex to drag from");
await drag([{ x: woolSpot.x, y: woolSpot.y }], 90, 40);
await sleep(500);
assert.deepEqual(await plays(), [], "a one-finger drag from a Pasture hex plays nothing");
await settle();
// #1539: the tray's new hole moves the island, so the pan starts on the hexes nearest its old fixed points (150,400 and
// 270,400), as it did before; a lone first finger on open water splashes by design (poke in isle-renderer.ts).
const panFrom = await page.evaluate(() => [[150, 400], [270, 400]].map(([x, y]) => {
  const near = window.__emberisle.getState().state.hexes.map((h) => window.__isle.screenOf(h.id)).filter(Boolean).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
  return { x: near.x, y: near.y };
}));
await drag(panFrom, 0, 60);
await sleep(500);
assert.deepEqual(await plays(), [], "a two-finger pan plays nothing");
await settle();
// #1539: the pinch starts on the hexes nearest its old fixed points (150,480 and 290,480), for the same reason as the pan.
const [pl, pr] = await page.evaluate(() => [[150, 480], [290, 480]].map(([x, y]) => {
  const near = window.__emberisle.getState().state.hexes.map((h) => window.__isle.screenOf(h.id)).filter(Boolean).sort((a, b) => Math.hypot(a.x - x, a.y - y) - Math.hypot(b.x - x, b.y - y))[0];
  return { x: near.x, y: near.y };
}));
assert.ok(pr.x - pl.x > 40, `the pinch's two fingers start on different hexes ${JSON.stringify([pl, pr])}`);
await touch("touchStart", [{ x: pl.x, y: pl.y, id: 1 }, { x: pr.x, y: pr.y, id: 2 }]);
for (let k = 1; k <= 8; k++) { await touch("touchMove", [{ x: pl.x - k * 8, y: pl.y, id: 1 }, { x: pr.x + k * 8, y: pr.y, id: 2 }]); await frames(1); }
await touch("touchEnd", []);
await sleep(500);
assert.deepEqual(await plays(), [], "a pinch plays nothing");
ok("drag, pan and pinch: silent");
await settle();

// #1543: two-finger pan or pinch starting on open water plays nothing.
await clear();
await drag([{ x: 60, y: 200 }, { x: 180, y: 200 }], 0, 60);
await sleep(500);
assert.deepEqual(await plays(), [], "a two-finger pan on open water plays nothing");
await settle();
await clear();
await touch("touchStart", [{ x: 60, y: 200, id: 1 }, { x: 180, y: 200, id: 2 }]);
for (let k = 1; k <= 8; k++) { await touch("touchMove", [{ x: 60 - k * 4, y: 200, id: 1 }, { x: 180 + k * 4, y: 200, id: 2 }]); await frames(1); }
await touch("touchEnd", []);
await sleep(500);
assert.deepEqual(await plays(), [], "a pinch on open water plays nothing");
ok("pan and pinch starting on water: silent");
await settle();

// A plain tap on open water plays plop once.
await clear();
await page.touchscreen.tap(60, 200);
await awaitPlay("plop.wav", 1, 500);
assert.deepEqual(await plays(), ["plop.wav"], "a tap on open water plays plop.wav");
ok("tap on open water: plop.wav once");
await settle();

// The pan and pinch above leave the view moved and zoomed in, where some boards have every Pasture hex off the screen. Go back to
// the fitted view, where the setup tap found one.
await page.evaluate(() => window.__isle.goHome());
await settle();

// An armed build: a tap on a Pasture hex plays nothing.
await page.evaluate(() => window.__emberisle.getState().setBuildMode("outpost"));
await frames(3);
await clear();
assert.ok(await tapHex("wool"), "armed: a Pasture hex is reachable, so it was tapped");
await sleep(600);
assert.deepEqual(await plays(), [], "armed: a Pasture tap plays nothing");
await page.evaluate(() => window.__emberisle.getState().setBuildMode("none"));
await frames(3);
await settle();
ok("armed build: a Pasture tap is silent");

// Muted: nothing.
await page.evaluate(async () => (await import("/src/lib/sound.ts")).setMuted(true));
await clear();
await sleep(500);
assert.ok(await tapHex("wool"), "muted: a Pasture hex is reachable, so it was tapped");
await sleep(600);
assert.deepEqual(await plays(), [], "muted: a tap plays nothing");
await page.evaluate(async () => (await import("/src/lib/sound.ts")).setMuted(false));
ok("muted: silent");

// #2782: at 568x320 (SE sideways, no notch) a corner's pick volume is about 6 px in radius, so a touch reaches 11 px there.
// A finger 9 px off a legal corner selects it; 14 px off does not; at 390x844 9 px past the volume's edge still picks nothing.
for (const [w, h, small] of [[568, 320, true], [390, 844, false]]) {
  const c = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
  await c.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
  const p = await c.newPage();
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`http://127.0.0.1:${PORT}/`);
  await p.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: STEP_MS });
  await p.getByRole("button", { name: "Pass and play" }).click();
  await p.waitForFunction(() => window.__emberisle?.getState().state && window.__isle.lastState, null, { timeout: STEP_MS });
  await p.evaluate(() => { const g = window.__emberisle; while (g.getState().state.phase === "rollOff") g.getState().dispatch({ type: "roll" }); });
  await p.waitForFunction(() => !document.querySelector('[data-testid="banner"]') && window.__isle.legalIds.size > 0, null, { timeout: STEP_MS });
  await p.evaluate(() => window.__isle.remeasure());
  await p.waitForFunction(() => !window.__isle.refitDue && !window.__isle.glide, null, { timeout: STEP_MS });
  await p.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); });
  // A legal corner and, `off` px from it in one of eight directions, a spot on the bare canvas, away from every dock mark.
  const find = (off) => p.evaluate(async (off) => {
    const { PICK_VERTEX_RADIUS } = await import("/src/lib/scene/mobile-fit.ts");
    const i = window.__isle, canvas = document.querySelector("canvas");
    const sphere = PICK_VERTEX_RADIUS * i.pxPerUnit(0, 0.35, 0);
    for (const id of i.legalIds) {
      const at = i.screenOf(id);
      for (let k = 0; k < 8; k++) {
        const d = off.abs ?? sphere + off.past;
        const x = at.x + d * Math.cos((k * Math.PI) / 4), y = at.y + d * Math.sin((k * Math.PI) / 4);
        if (document.elementFromPoint(x, y) !== canvas) continue;
        if (i.dockPositions.some((q) => Math.abs(x - q.x) <= 22 && Math.abs(y - q.y) <= 22)) continue;
        if ([...i.legalIds].some((o) => o !== id && Math.hypot(i.screenOf(o).x - x, i.screenOf(o).y - y) < d)) continue;
        return { id, x, y, sphere };
      }
    }
    return null;
  }, off);
  const tapped = async (spot) => {
    assert.ok(spot, `${w}x${h}: a corner with bare canvas beside it`);
    await p.touchscreen.tap(spot.x, spot.y);
    await p.evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); });
    return p.evaluate(() => window.__emberisle.getState().pendingPlace?.id ?? null);
  };
  if (small) {
    const far = await find({ abs: 14 });
    assert.equal(await tapped(far), null, `${w}x${h}: a tap 14 px off a corner selects nothing`);
    const near = await find({ abs: 9 });
    assert.ok(near.sphere < 7, `${w}x${h}: the corner's own volume is under 7 px (${near.sphere.toFixed(1)})`);
    assert.equal(await tapped(near), near.id, `${w}x${h}: a tap 9 px off a corner selects it`);
    ok(`${w}x${h}: a corner is picked from 9 px off (its volume is ${near.sphere.toFixed(1)} px), not from 14`);
  } else {
    const near = await find({ past: 3 });
    assert.equal(await tapped(near), null, `${w}x${h}: a tap just past a corner's volume selects nothing, as before`);
    ok(`${w}x${h}: corner picking unchanged`);
  }
  await c.close();
}

assert.deepEqual(errors, [], "no console errors");
console.log("PASS board-touch-prove");
await browser.close();
await vite.close();
process.exit(0);
