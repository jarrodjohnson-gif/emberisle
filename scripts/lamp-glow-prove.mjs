// #3528: the lamps' soft glow (src/lib/scene/lamp-glow.ts), on an upright and a sideways iPhone with the full Hex Jelly scenes
// and the crystal sea. Pictures are read back pixel by pixel, the glow on against off:
// - it shows, as one more draw a pass (the crystal sea draws what is see-through under the water and over it), and in the overhead and the diorama view it changes no pixel inside a token's clear ring;
// - it is out while a legal spot pulses and while a paying hex glows, and comes back after;
// - the blocked hex has none, and the wayfarer's lantern is the dimmest;
// - it holds still: the clock does not change it, and with reduced motion it is on or off, never between;
// - a new board has one glow of its own, and the Classic look and the lite board have none;
// - a hex under fog has none, and gets it when the fog lifts, on the board that is up;
// - a closed table frees the glow's shape and material.
// Run: npm run lamp-glow-prove. Port from VITE_PORT, default 8294.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const port = Number(process.env.VITE_PORT) || 8294;
const vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
// docs/design/tokens.md: nothing but the token within this many world units of its middle.
const CLEAR = 0.31;

async function table(viewport, storage = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
  await context.addInitScript((extra) => {
    for (const [k, v] of Object.entries({ "emberisle-water": "crystal", "emberisle-jelly": "full", ...extra })) localStorage.setItem(k, v);
  }, storage);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}`);
  await page.getByRole("button", { name: "Pass and play", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__emberisle.getState().screen === "play");
  return page;
}
const built = (page) => page.waitForFunction(() => { const i = window.__isle; return i?.shore && i.landReady && i.lamps?.mesh && i.waterPath === "crystal"; }, null, { timeout: 120_000 });
const still = (page) => page.waitForFunction(() => { const i = window.__isle; return !i.walk && !i.glide && !i.refitDue && !i.flashes.length && !i.appearance.busy(); }, null, { timeout: 60_000 });
// The page's own loop brings the glow to `level`.
const reaches = (page, level) => page.waitForFunction((want) => window.__isle.lamps.level === want, level, { timeout: 30_000 });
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

// The held board with the glow and without it, in this view: how many pixels differ, and the nearest to a token's middle.
const compare = (page) => page.evaluate(() => {
  const i = window.__isle, r = i.renderer, gl = r.getContext(), W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
  r.setAnimationLoop(null);
  i.probe = null;
  i.lamps.level = 1;
  const spots = i.lamps.spots;
  const shot = (on) => {
    i.lamps.spots = on ? spots : [];
    r.info.autoReset = false;
    r.info.reset();
    i.draw();
    const px = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
    r.info.autoReset = true;
    return { px, calls: r.info.render.calls };
  };
  // The shadows of what holds still are kept after a few frames (frame-share.ts); until then the draws a frame makes vary.
  for (let n = 0; n < 12; n++) shot(false);
  const off = shot(false), again = shot(false), on = shot(true), dpr = W / r.domElement.clientWidth;
  // The tokens where they are on the screen, and how many pixels a world unit is there.
  const tokens = i.tokens.map((t) => {
    const p = t.position, s = i.screenAt(p.x, p.y, p.z);
    return { x: s.x * dpr, y: H - s.y * dpr, unit: i.pxPerUnit(p.x, p.y, p.z) * dpr, pip: t.userData.token };
  });
  let lit = 0, noise = 0, near = { at: Infinity };
  for (let k = 0; k < on.px.length; k += 4) {
    const d = Math.max(Math.abs(on.px[k] - off.px[k]), Math.abs(on.px[k + 1] - off.px[k + 1]), Math.abs(on.px[k + 2] - off.px[k + 2]));
    if (again.px[k] !== off.px[k]) noise++;
    if (!d) continue;
    lit++;
    const x = (k / 4) % W + 0.5, y = Math.floor(k / 4 / W) + 0.5;
    for (const t of tokens) {
      const at = Math.hypot(x - t.x, y - t.y) / t.unit;
      if (at < near.at) near = { at, pip: t.pip, d };
    }
  }
  r.setAnimationLoop(i.tick);
  return { view: i.view, lit, noise, near, share: lit / (W * H), more: on.calls - off.calls, spots: spots.length, tokens: tokens.length, unit: tokens[0].unit };
});
// The table's own view switch.
const look = async (page, view) => {
  await page.evaluate((v) => window.__emberisle.getState().setViewChoice(v), view);
  await page.waitForFunction((v) => window.__isle.view === v && window.__isle.fit, view, { timeout: 30_000 });
  await still(page);
};

try {
  for (const [name, viewport] of [["upright", { width: 440, height: 956 }], ["sideways", { width: 956, height: 440 }]]) {
    const page = await table(viewport);
    await built(page);
    // Past the roll for who starts, a legal spot pulses for each settlement and path of the setup.
    await page.evaluate(() => { const G = window.__emberisle; while (G.getState().state.phase === "rollOff") G.getState().dispatch({ type: "roll" }); });
    await page.waitForFunction(() => window.__isle.marks.children.length > 0);
    assert.equal(await page.evaluate(() => window.__isle.marks.children.some((m) => m.userData.baseGlow !== undefined)), true, `${name}: legal spots pulse in the setup`);
    await reaches(page, 0);
    assert.equal(await page.evaluate(() => window.__isle.lamps.mesh.visible), false, `${name}: no glow while legal spots pulse`);
    assert.equal(await setUp(page), "roll", `${name}: the table is past the setup`);
    await still(page);
    await reaches(page, 1);
    for (const view of ["overhead", "diorama"]) {
      await look(page, view);
      const c = await compare(page);
      assert.equal(c.view, view);
      assert.equal(c.noise, 0, `${name} ${view}: a held board draws the same picture twice`);
      assert.ok(c.spots >= 15 && c.lit > 1000, `${name} ${view}: the glow shows (${c.spots} lamps, ${c.lit} pixels)`);
      assert.ok(c.near.at > CLEAR, `${name} ${view}: no glow within ${CLEAR} of a token's middle (${c.near.at.toFixed(3)} at a ${c.near.pip})`);
      assert.equal(c.more, 2, `${name} ${view}: one more draw in each of the crystal sea's two passes (${c.more})`);
      console.log(`ok   ${name} ${view}: ${c.spots} lamps change ${c.lit} pixels, one draw a pass; the nearest to any of ${c.tokens} tokens is ${c.near.at.toFixed(3)} units from its middle`);
    }
    if (name === "sideways") {
      await page.context().close();
      continue;
    }

    // A paying hex: out and back.
    await look(page, "overhead");
    await page.evaluate(() => { const i = window.__isle; i.flashHexes([i.tokens[0].userData.hex]); i.wake(); });
    await reaches(page, 0);
    assert.ok(await page.evaluate(() => window.__isle.flashes.length > 0), "the glow is out while the paying hex still glows");
    await reaches(page, 1);
    console.log("ok   out while legal spots pulse and while a paying hex glows, back after");

    // The wayfarer on a forest hex: its fire goes, every other lamp stays, and his own is the dimmest.
    const blocked = await page.evaluate(() => {
      const i = window.__isle, G = window.__emberisle, s = G.getState().state;
      const hex = s.hexes.find((h) => h.terrain === "forest" && h.id !== s.robberHex) ?? s.hexes.find((h) => h.terrain === "ore");
      G.setState({ state: { ...s, robberHex: hex.id } });
      i.wake();
      return hex.id;
    });
    await page.waitForFunction((id) => { const i = window.__isle; return i.lastState.robberHex === id && i.appearance.byHex.get(id).h.dull === 1; }, blocked, { timeout: 30_000 });
    await still(page);
    const lamps = await page.evaluate((id) => {
      const i = window.__isle, h = i.appearance.byHex.get(id).h, a = i.lamps.mesh.geometry.getAttribute("aLamp");
      i.draw();
      const at = i.lamps.spots.map((s, n) => ({ k: a.getW(n), here: s.hex === h, his: !!s.walks }));
      const his = i.lamps.spots.find((s) => s.walks);
      const flame = his.walks.getWorldPosition(his.at.clone());
      return { here: at.filter((s) => s.here).map((s) => s.k), his: at.filter((s) => s.his).map((s) => s.k), rest: at.filter((s) => !s.here && !s.his).map((s) => s.k), off: flame.distanceTo(his.at) };
    }, blocked);
    assert.ok(lamps.here.length > 0 && lamps.here.every((k) => k === 0), `no glow on the blocked hex (${lamps.here})`);
    assert.equal(lamps.his.length, 1, "the wayfarer carries one lamp");
    assert.ok(lamps.rest.every((k) => k > 0 && k >= lamps.his[0]), `his is no brighter than the others (${lamps.his[0]})`);
    assert.ok(lamps.off < 1e-3, "his glow is where his lantern is");
    console.log(`ok   none on the blocked hex; the wayfarer's lantern at ${lamps.his[0].toFixed(2)} of the others' strength, where he stands`);

    // Nothing flickers: over a second of the running clock no strength, colour or size changes.
    const steady = await page.evaluate(async () => {
      const i = window.__isle, seen = new Set();
      const t0 = i.jellyT, f0 = i.renders;
      while (i.jellyT - t0 < 1 || i.renders - f0 < 8) {
        const m = i.lamps.mesh;
        seen.add(JSON.stringify([m.material.uniforms.uLevel.value, [...m.geometry.getAttribute("aLamp").array], i.lamps.spots.map((_, n) => m.instanceMatrix.array[n * 16])]));
        await new Promise((r) => setTimeout(r, 40));
      }
      return { seen: seen.size, frames: i.renders - f0 };
    });
    assert.equal(steady.seen, 1, `the light holds still (${steady.seen} states in ${steady.frames} frames)`);

    // Reduced motion: on or off.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const steps = await page.evaluate(async () => {
      const i = window.__isle, seen = [], draw = i.draw;
      i.draw = function () { draw.call(i); seen.push(i.lamps.level); };
      i.flashHexes([i.tokens[0].userData.hex]);
      i.wake();
      const t0 = performance.now();
      while (!(seen.includes(0) && seen.at(-1) === 1) && performance.now() - t0 < 30_000) await new Promise((r) => setTimeout(r, 30));
      delete i.draw;
      return seen;
    });
    assert.ok(steps.includes(0) && steps.at(-1) === 1 && steps.every((l) => l === 0 || l === 1), `reduced motion: on or off, never between (${[...new Set(steps)]})`);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    console.log(`ok   still over ${steady.frames} frames; with reduced motion only on or off`);

    // The Classic look has no lamps, and Jelly brings them back.
    await page.evaluate(() => window.__emberisle.getState().setBoardLook("classic"));
    await page.waitForFunction(() => window.__isle.landState.displayed === "classic" && !window.__isle.lamps.mesh.visible, null, { timeout: 60_000 });
    await page.evaluate(() => window.__emberisle.getState().setBoardLook("jelly"));
    await page.waitForFunction(() => window.__isle.landState.displayed === "jelly" && window.__isle.lamps.mesh.visible, null, { timeout: 60_000 });
    // A new deal: its own lamps, and only those.
    const was = await page.evaluate(() => { const i = window.__isle; window.__was = i.lamps.spots; window.__emberisle.getState().startHotseat(3); return i.lamps.spots.length; });
    await page.waitForFunction(() => window.__isle.lamps.spots !== window.__was && window.__isle.shore && window.__isle.landReady, null, { timeout: 60_000 });
    await page.waitForFunction(() => window.__isle.lamps.spots.some((s) => !s.hex && !s.walks), null, { timeout: 60_000 });
    const next = await page.evaluate(() => {
      const i = window.__isle, here = new Set([...i.appearance.byHex.values()].map((e) => e.h));
      let n = 0;
      i.scene.traverse((o) => { if (o.name === "lamp-glow") n++; });
      return { n, count: i.lamps.mesh.count, spots: i.lamps.spots.length, own: i.lamps.spots.every((s) => !s.hex || here.has(s.hex)) };
    });
    assert.deepEqual([next.n, next.count, next.own], [1, next.spots, true], "a new board has one glow, over its own lamps");
    console.log(`ok   none in the Classic look; a new board has its own (${was} lamps, then ${next.spots})`);

    // Fog over the ore hexes takes their lanterns; lifting it joins those hexes to the same board, and their glow with them.
    const fog = (on) => page.evaluate((veiled) => {
      const G = window.__emberisle, s = G.getState().state;
      G.setState({ state: { ...s, hexes: s.hexes.map((h) => (h.terrain !== "ore" ? h : { ...h, veiled: veiled || undefined })) } });
      window.__isle.wake();
    }, on);
    const onOre = () => page.evaluate(() => {
      const i = window.__isle, ore = i.lastState.hexes.filter((h) => h.terrain === "ore").map((h) => i.appearance.byHex.get(h.id)?.h);
      return { ore: ore.length, lit: ore.filter((h) => h && i.lamps.spots.some((s) => s.hex === h)).length, spots: i.lamps.spots.length, same: i.appearance === window.__fogged };
    });
    // Every open hex's land stands and the harbour is in, and a few frames have been drawn since.
    const landed = async (veiled) => {
      await page.waitForFunction((v) => {
        const i = window.__isle, s = i.lastState;
        return s.hexes.every((h) => h.terrain !== "ore" || !!h.veiled === v) && i.shore && i.landReady && !i.slabs && s.hexes.every((h) => h.veiled || Number.isFinite(i.jellyBoard.groundAt(h.id, 0, 0)));
      }, veiled, { timeout: 60_000 });
      await page.evaluate(() => { window.__from = window.__isle.renders; });
      await page.waitForFunction(() => { const i = window.__isle; i.wake(); return i.renders > window.__from + 3; }, null, { timeout: 30_000 });
    };
    const clear = await onOre();
    assert.ok(clear.ore > 0 && clear.lit === clear.ore, `every ore hex has its lantern's glow (${clear.lit} of ${clear.ore})`);
    await fog(true);
    await landed(true);
    const hid = await onOre();
    assert.equal(hid.lit, 0, `no glow on an ore hex under fog (${hid.lit})`);
    await page.evaluate(() => { window.__fogged = window.__isle.appearance; });
    await fog(false);
    await landed(false);
    const back = await onOre();
    assert.equal(back.same, true, "the fog lifts on the board that is up, not on a new one");
    assert.deepEqual([back.lit, back.spots], [clear.ore, clear.spots], `the glow comes with the hexes the fog uncovers (${back.lit} of ${clear.ore})`);
    console.log(`ok   fog hides the glow of ${clear.ore} ore hexes (${hid.spots} lamps), and lifting it brings them back (${back.spots})`);

    // Closing the table.
    const freed = await page.evaluate(() => {
      const i = window.__isle, mesh = i.lamps.mesh, seen = [];
      for (const [name, o] of [["shape", mesh.geometry], ["material", mesh.material], ["mesh", mesh]]) o.addEventListener("dispose", () => seen.push(name));
      i.dispose();
      return seen.sort();
    });
    assert.deepEqual(freed, ["material", "mesh", "shape"], "a closed table frees the glow");
    console.log("ok   a closed table frees the glow's shape and material");
    await page.context().close();
  }

  // The lite board, where a software GPU shares the CPU with the page, never loads it.
  const lite = await table({ width: 440, height: 956 }, { "emberisle-jelly": "lite" });
  await lite.waitForFunction(() => window.__isle?.landReady && window.__isle.renders > 5, null, { timeout: 60_000 });
  assert.equal(await lite.evaluate(() => window.__isle.lite && window.__isle.lamps), null, "the lite board has no glow");
  assert.deepEqual(errors, [], "no page errors");
  console.log("lamp-glow-prove: all checks passed");
} finally {
  await browser.close();
  await vite.close();
}
