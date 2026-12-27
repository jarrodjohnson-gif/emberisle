// #3111: a phone takes back a page's graphics memory (in the background, short of memory, after the lock screen) and gives it
// back later. The board must return by itself, exactly as it was. In the browser at 390x844, with WEBGL_lose_context:
// - on the light and the full board, in both board looks, and on the crystal sea: the picture after a loss and a return is
//   the picture from before it; the same on the title, in the waiting room, twice in a row, and with a zoomed and panned eye;
// - a loss while the page is hidden, while the board is still loading, during a dice roll and during a camera move;
// - after the return a tap on a highlighted corner selects it, and the settlement placed there is drawn;
// - after 5 losses the geometries, textures, programs, page listeners and three's own listeners count what they did after one;
// - a context that never returns gives a new canvas and renderer with the same picture and the same eye (not while the page is
//   hidden), and a second one the "3D view unavailable" note, over a table that still plays.
// A picture is one frame of the page's own loop at a held clock, so the sea and the scenes stand where they stood; the sea's
// visitors (dolphin, turtle, whale), which keep their own time, are left out. It is only
// taken once the loop has drawn on its own again: taking it never wakes a stuck board.
// Run: npm run context-loss-prove. Port from VITE_PORT, default 8468. ONLY=<part of a case's name> runs those cases.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8468;
const STEP_MS = 60_000;
// Mirrors CONTEXT_WAIT_MS in src/lib/scene/isle-renderer.ts.
const CONTEXT_WAIT_MS = 4000;
// The share of pixels that may differ by more than 8 of 255 in a channel, and the mean difference allowed.
const FAR_SHARE = 0.001;
const MEAN = 0.1;
const SHOTS = "test-results/context-loss";
mkdirSync(SHOTS, { recursive: true });

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// Runs in the page before anything else.
const helpers = () => {
  // Listeners now on the window, the document and any element.
  const live = new Map();
  const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
  const slot = (target, type, opts) => `${type}|${Boolean(typeof opts === "object" ? opts?.capture : opts)}`;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (fn && !(typeof opts === "object" && (opts?.once || opts?.signal)) && (this === window || this === document || this instanceof Element)) {
      if (!live.has(this)) live.set(this, new Map());
      const at = live.get(this);
      const key = slot(this, type, opts);
      if (!at.has(key)) at.set(key, new Set());
      at.get(key).add(fn);
    }
    return add.call(this, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, opts) {
    live.get(this)?.get(slot(this, type, opts))?.delete(fn);
    return remove.call(this, type, fn, opts);
  };
  const pageListeners = () => {
    let n = 0;
    for (const [target, at] of live) if (!(target instanceof Element) || target.isConnected) for (const fns of at.values()) n += fns.size;
    return n;
  };
  const rafs = (ok, ms, what) => new Promise((done, fail) => {
    const t0 = performance.now();
    const poll = () => (ok() ? done() : performance.now() - t0 > ms ? fail(new Error(what)) : setTimeout(poll, 30));
    poll();
  });
  const heard = (canvas, type) => new Promise((done, fail) => {
    const late = setTimeout(() => fail(new Error(`no ${type}`)), 10_000);
    canvas.addEventListener(type, () => (clearTimeout(late), done()), { once: true });
  });
  window.__loss = {
    gl: () => window.__isle.renderer.getContext(),
    // The loop's own frames since `from`; never asks for one.
    frames: (n, ms = 60_000) => {
      const isle = window.__isle;
      const from = isle.renders;
      return rafs(() => isle.renders >= from + n, ms, `the board drew ${isle.renders - from} of ${n} new frames in ${ms} ms`);
    },
    settled: (ms = 60_000) => rafs(() => {
      const i = window.__isle;
      // The full board's shore arrives in its own chunk after the land, and so do the light board's painted dock planks.
      const planks = () => i.land.children.some((o) => o.material?.map && o.material.map === i.liteMarkTex);
      return i.landReady && (i.lite ? !i.docks.length || planks() : i.shore) && !i.glide && !i.landings.length && !i.flashes.length && !i.payingPieces.length && !i.flights?.busy && !i.walk && !i.dust.active && !i.appearance?.busy() && !i.relayout && !i.refitDue;
    }, ms, "the board never settled"),
    lose: () => {
      const { canvas } = (window.__gl = window.__loss.gl());
      window.__ext = window.__gl.getExtension("WEBGL_lose_context");
      const gone = heard(canvas, "webglcontextlost");
      window.__ext.loseContext();
      return gone;
    },
    // Gives back the context that `lose` took.
    back: () => {
      const here = heard(window.__gl.canvas, "webglcontextrestored");
      window.__ext.restoreContext();
      return here;
    },
    // One frame of the renderer's own loop at a held clock, as pixels (and a picture for a person).
    snap: () => {
      const i = window.__isle;
      const { clock } = i;
      const held = { lastFrame: i.lastFrame, eye: i.camera.position.clone() };
      // The dolphin, turtle and whale keep a clock of their own.
      const visitors = [i.oceanLife.group, i.oceanLife.fish];
      for (const v of visitors) v.visible = false;
      // Nor does the title's eye circle on.
      i.controls.update = () => i.camera.lookAt(i.controls.target);
      // Later than any case runs: a time a roll could fall next to would catch its hex mid-squash.
      clock.getElapsed = () => 500;
      clock.getDelta = () => 0;
      const c = document.createElement("canvas");
      try {
        // Bruno leans into his pose a little more on each frame, so how far he is depends on how many a machine has drawn:
        // let him get there.
        for (let k = 0; k < 100; k++) i.bruno.update(500, false);
        // Twice: a frame's pose can follow the one before it.
        for (let k = 0; k < 2; k++) {
          i.camera.position.copy(held.eye);
          i.busyUntil = performance.now() + 1000;
          i.lastFrame = 0;
          i.dropFence();
          const { renders } = i;
          i.tick();
          if (i.renders === renders) throw new Error("the held frame was not drawn");
        }
        const from = i.renderer.domElement;
        [c.width, c.height] = [from.width, from.height];
        c.getContext("2d").drawImage(from, 0, 0);
      } finally {
        for (const v of visitors) v.visible = true;
        delete i.controls.update;
        delete clock.getElapsed;
        delete clock.getDelta;
        i.lastFrame = held.lastFrame;
        i.camera.position.copy(held.eye);
      }
      return c;
    },
    keep: (name) => {
      const c = window.__loss.snap();
      (window.__kept ??= {})[name] = c;
      return c.toDataURL("image/png");
    },
    diff: (a, b) => {
      const [x, y] = [a, b].map((n) => window.__kept[n]);
      if (x.width !== y.width || x.height !== y.height) return { far: 1, mean: 255, size: [x.width, x.height, y.width, y.height] };
      const [p, q] = [x, y].map((c) => c.getContext("2d").getImageData(0, 0, c.width, c.height).data);
      let far = 0, sum = 0;
      const colours = new Set();
      for (let k = 0; k < p.length; k += 4) {
        const d = Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2]));
        sum += d;
        if (d > 8) far++;
        colours.add((q[k] >> 4) * 256 + (q[k + 1] >> 4) * 16 + (q[k + 2] >> 4));
      }
      return { far: +(far / (p.length / 4)).toFixed(5), mean: +(sum / (p.length / 4)).toFixed(4), colours: colours.size };
    },
    // Notes every object that anything asks to be told of its dispose, wherever three keeps it.
    watchThree: () => {
      let proto = window.__isle.scene;
      while (!Object.hasOwn(proto, "addEventListener")) proto = Object.getPrototypeOf(proto);
      const add = proto.addEventListener;
      window.__heard = [];
      const met = new WeakSet();
      proto.addEventListener = function (type, fn) {
        if (type === "dispose" && !met.has(this)) { met.add(this); window.__heard.push(new WeakRef(this)); }
        return add.call(this, type, fn);
      };
    },
    counts: async () => {
      const i = window.__isle;
      const { info } = i.renderer;
      // Draw everything, in view or not, and the sea's visitors too: what moves by itself would be counted in one reading and
      // not in another.
      const shown = [], sea = new Set();
      for (const g of [i.oceanLife.group, i.oceanLife.fish]) g.traverse((o) => sea.add(o));
      i.scene.traverse((o) => shown.push([o, o.visible, o.frustumCulled]));
      for (const [o] of shown) o.frustumCulled = false;
      const from = i.renders;
      await rafs(() => {
        for (const o of sea) o.visible = true;
        i.wake();
        return i.renders >= from + 4;
      }, 60_000, "no frame with everything drawn");
      for (const [o, visible, culled] of shown) [o.visible, o.frustumCulled] = [visible, culled];
      // three's own listeners, on every object that has had one since watchThree.
      let three = 0;
      for (const o of window.__heard) three += o.deref()?._listeners?.dispose?.length ?? 0;
      return { geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs.length, page: pageListeners(), three };
    },
    // Hidden, as the page sees it.
    hide: (v) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => v });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (v ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    },
    // Plays the shared table on to `phase`, always taking the first choice.
    playTo: (phase) => {
      const g = window.__emberisle;
      for (let k = 0; k < 60 && g.getState().state.phase !== phase; k++) {
        const s = g.getState();
        const ph = s.state.phase;
        const hi = s.highlights();
        if (ph === "rollOff" || ph === "roll") s.dispatch({ type: "roll" });
        else if (ph === "setupSettle") s.pickVertex(hi.vertices[0]);
        else if (ph === "setupRoad") s.pickEdge(hi.edges[0]);
        else throw new Error(`no way on from ${ph} to ${phase}`);
      }
    },
  };
};

const results = [];
async function open({ jelly = "lite", look = "jelly", water = "simple", ready = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(([j, w]) => {
    localStorage.setItem("emberisle-jelly", j);
    localStorage.setItem("emberisle-water", w);
  }, [jelly, water]);
  await ctx.addInitScript(helpers);
  const page = await ctx.newPage();
  page.setDefaultTimeout(STEP_MS);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => (m.type() === "error" || /INVALID_|does not belong/.test(m.text())) && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle);
  if (look !== "jelly") await page.evaluate((v) => window.__emberisle.getState().setBoardLook(v), look);
  if (ready) await page.waitForFunction(() => window.__isle.landReady && window.__isle.renders > 0);
  return { page, errors, close: () => ctx.close() };
}
const table = async (page, phase = "roll") => {
  await page.evaluate((phase) => {
    window.__emberisle.getState().startHotseat(3);
    window.__loss.playTo(phase);
  }, phase);
  await settle(page);
};
const settle = (page) => page.evaluate(async () => { await window.__loss.frames(2); await window.__loss.settled(); });
const keep = async (page, name, file) => {
  const url = await page.evaluate((n) => window.__loss.keep(n), name);
  if (file) (await import("node:fs")).writeFileSync(`${SHOTS}/${file}-${name}.png`, Buffer.from(url.split(",")[1], "base64"));
};
// The title's eye circles slowly, so its picture is taken from one held place.
const keepAt = (page, name) => page.evaluate((n) => {
  const { position } = window.__isle.camera;
  position.copy((window.__eye ??= position.clone()));
  window.__loss.keep(n);
}, name);
const cycle = (page, away = 400) => page.evaluate(async (away) => {
  await window.__loss.lose();
  await new Promise((r) => setTimeout(r, away));
  await window.__loss.back();
}, away);
// The board draws by itself again, and settles.
const returned = async (page, name) => {
  await page.evaluate(() => window.__loss.frames(3, 20_000)).catch((e) => assert.fail(`${name}: after the return ${e.message.split("\n")[0]}`));
  await page.evaluate(() => window.__loss.settled());
};
const same = async (page, name, a = "before", b = "after", { far = FAR_SHARE, mean = MEAN } = {}) => {
  const d = await page.evaluate(([a, b]) => window.__loss.diff(a, b), [a, b]);
  console.log(`    ${name}: ${JSON.stringify(d)}`);
  assert.ok(d.far <= far && d.mean <= mean, `${name}: the picture changed: ${JSON.stringify(d)}`);
  // A blank board has a handful of colours; two blank ones must not pass as the same.
  assert.ok(d.colours >= 40, `${name}: the picture is blank: ${JSON.stringify(d)}`);
};
const clean = (errors, name, allow = /$^/) => assert.deepEqual(errors.filter((e) => !allow.test(e)), [], `${name}: errors`);

const cases = [];
const add = (name, run) => cases.push([name, run]);

for (const [jelly, look, water] of [["lite", "jelly", "simple"], ["lite", "classic", "simple"], ["full", "jelly", "crystal"], ["full", "classic", "simple"]]) {
  add(`in a game, ${jelly} board, ${look} look, ${water} sea`, async (name) => {
    const t = await open({ jelly, look, water });
    await table(t.page);
    const file = `${jelly}-${look}-${water}`;
    // The classic board's sheep wander: they stand still from here on.
    if (look === "classic") await t.page.evaluate(() => (window.__isle.appearance.update = () => {}));
    await keep(t.page, "before", file);
    await cycle(t.page);
    await returned(t.page, name);
    await keep(t.page, "after", file);
    await same(t.page, name);
    clean(t.errors, name);
    await t.close();
  });
}

add("on the title and in the waiting room", async (name) => {
  const t = await open();
  for (const screen of ["title", "lobby"]) {
    if (screen === "lobby") await t.page.evaluate(() => window.__emberisle.setState({ screen: "lobby" }));
    await settle(t.page);
    await t.page.evaluate(() => delete window.__eye);
    await keepAt(t.page, "before");
    await cycle(t.page);
    await returned(t.page, `${name}, ${screen}`);
    await keepAt(t.page, "after");
    await same(t.page, `${name}, ${screen}`);
  }
  clean(t.errors, name);
  await t.close();
});

for (const [jelly, water] of [["lite", "simple"], ["full", "crystal"]]) add(`five times, zoomed in and moved, with nothing left over, ${jelly} board`, async (name) => {
  const t = await open({ jelly, water });
  await table(t.page);
  await t.page.evaluate(() => window.__loss.watchThree());
  await t.page.evaluate(() => {
    const i = window.__isle;
    i.applyPose({ ...i.pose(), zoom: 1.7, tx: 0.8, tz: 0.5, azimuth: 0.4 });
    i.wake();
  });
  await settle(t.page);
  const eye = () => t.page.evaluate(() => window.__isle.pose());
  const was = await eye();
  await keep(t.page, "before", "zoomed");
  const cdp = await t.page.context().newCDPSession(t.page);
  const counts = [];
  // The fourth and fifth come together: the memory goes again before the board has drawn.
  for (const n of [1, 2, 3, 5]) {
    if (n === 5) await cycle(t.page, 50);
    await cycle(t.page, n === 5 ? 50 : 400);
    await returned(t.page, `${name}, loss ${n}`);
    await keep(t.page, "after", "zoomed");
    await same(t.page, `${name}, loss ${n}`);
    // three drops its old shadow material on each return, so what nothing holds any more is cleared away first.
    await cdp.send("HeapProfiler.collectGarbage");
    counts.push(await t.page.evaluate(() => window.__loss.counts()));
  }
  // What a picture cannot show here: the colour behind the sea, and a water probe under way, which would take the first slow
  // frames after a return for a slow GPU and change the sea.
  const kept = await t.page.evaluate(async () => {
    const i = window.__isle;
    const colour = () => i.renderer.getClearColor(i.scene.fog.color.clone()).getHex();
    const was = colour();
    i.probe = { stage: i.waterPath, frames: 9, ms: 80 };
    await window.__loss.lose();
    // A browser takes no return while it is still telling the page of the loss.
    await new Promise((r) => setTimeout(r, 50));
    await window.__loss.back();
    const { stage, frames, ms } = i.probe;
    i.probe = null;
    return { was, now: colour(), probe: { stage, frames, ms } };
  });
  assert.equal(kept.now, kept.was, `${name}: the colour behind the sea`);
  assert.deepEqual(kept.probe, { stage: water, frames: 0, ms: 0 }, `${name}: the water probe starts its stage over`);
  console.log(`    counts ${JSON.stringify(counts)}`);
  for (const c of counts) assert.deepEqual(c, counts[0], `${name}: something is left over`);
  assert.deepEqual(await eye(), was, `${name}: the eye moved`);
  clean(t.errors, name);
  await t.close();
});

add("while the page is hidden", async (name) => {
  const t = await open();
  await table(t.page);
  await keep(t.page, "before");
  await t.page.evaluate(async (ms) => {
    window.__first = window.__isle;
    window.__loss.hide(true);
    await window.__loss.lose();
    // Longer than the wait for a lost context: a hidden page gives nothing up.
    await new Promise((r) => setTimeout(r, ms));
    window.__loss.hide(false);
    await new Promise((r) => setTimeout(r, 300));
    await window.__loss.back();
  }, CONTEXT_WAIT_MS + 1500);
  await returned(t.page, name);
  assert.ok(await t.page.evaluate(() => window.__isle === window.__first), `${name}: the renderer was replaced`);
  await keep(t.page, "after");
  await same(t.page, name);
  clean(t.errors, name);
  await t.close();
});

add("while the board is still loading", async (name) => {
  const t = await open({ ready: false });
  assert.equal(await t.page.evaluate(() => window.__isle.landReady), false, `${name}: the board was already loaded`);
  await cycle(t.page, 1200);
  await returned(t.page, name);
  await table(t.page);
  await keep(t.page, "after", "loading");
  // The same table on a page that never lost anything.
  const fresh = await open();
  const state = await t.page.evaluate(() => window.__emberisle.getState().state);
  await fresh.page.evaluate((state) => {
    window.__emberisle.getState().startHotseat(3);
    window.__emberisle.setState({ state });
  }, state);
  await settle(fresh.page);
  const url = await fresh.page.evaluate(() => window.__loss.keep("before"));
  await t.page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    [c.width, c.height] = [img.width, img.height];
    c.getContext("2d").drawImage(img, 0, 0);
    window.__kept.before = c;
  }, url);
  await same(t.page, name);
  clean(t.errors, name);
  await fresh.close();
  await t.close();
});

add("during a dice roll and during a camera move", async (name) => {
  const t = await open();
  await table(t.page);
  // The same roll twice: once undisturbed, once with the loss in the middle of it.
  const roll = () => t.page.evaluate(() => {
    const g = window.__emberisle;
    // A double, so the hexes pay and nobody has to move the wayfarer.
    crypto.getRandomValues = (a) => a.fill(3);
    g.setState({ state: (window.__start ??= g.getState().state) });
    g.getState().dispatch({ type: "roll" });
    return g.getState().state.dice;
  });
  const dice = await roll();
  await settle(t.page);
  await keep(t.page, "before", "roll");
  await t.page.evaluate(() => window.__emberisle.setState({ state: window.__start }));
  await settle(t.page);
  assert.deepEqual(await roll(), dice, `${name}: the same roll`);
  await t.page.evaluate(() => window.__loss.frames(1));
  await cycle(t.page);
  await returned(t.page, `${name}, roll`);
  await keep(t.page, "after", "roll");
  await same(t.page, `${name}, roll`);
  // Away from home, then the glide home, lost half way.
  const midway = await t.page.evaluate(async () => {
    const i = window.__isle;
    i.applyPose({ ...i.pose(), zoom: 2, tx: 1, azimuth: 0.6 });
    const away = i.pose();
    i.goHome();
    const { to, start } = i.glide;
    // Half way by the glide's own clock, however slow the frames, and lost there before the next one.
    const now = performance.now;
    performance.now = () => start + 140;
    i.lastFrame = 0;
    i.tick();
    performance.now = now;
    const at = i.pose().zoom;
    const moving = Boolean(i.glide) && at < away.zoom && at > to.zoom;
    await window.__loss.lose();
    await new Promise((r) => setTimeout(r, 400));
    await window.__loss.back();
    return moving;
  });
  assert.ok(midway, `${name}: the camera was not moving`);
  await returned(t.page, `${name}, camera`);
  await keep(t.page, "after", "camera");
  await same(t.page, `${name}, camera`);
  clean(t.errors, name);
  await t.close();
});

add("a tap and a move after the return", async (name) => {
  const t = await open();
  await table(t.page, "setupSettle");
  await cycle(t.page);
  await returned(t.page, name);
  await keep(t.page, "before", "move");
  const spot = await t.page.evaluate(() => {
    const i = window.__isle;
    const ids = window.__emberisle.getState().highlights().vertices;
    const r = i.renderer.domElement.getBoundingClientRect();
    // The highlighted corner nearest the middle of the canvas, clear of the bars.
    return ids.map((id) => ({ id, ...i.screenOf(id) })).sort((a, b) => Math.hypot(a.x - r.width / 2, a.y - r.height * 0.4) - Math.hypot(b.x - r.width / 2, b.y - r.height * 0.4))[0];
  });
  await t.page.touchscreen.tap(spot.x, spot.y);
  await t.page.waitForFunction((id) => window.__emberisle.getState().pendingPlace?.id === id, spot.id);
  await t.page.getByRole("button", { name: "Place", exact: true }).click();
  await t.page.waitForFunction((id) => window.__emberisle.getState().state.buildings?.[id] || window.__emberisle.getState().state.phase === "setupRoad", spot.id);
  await returned(t.page, name);
  await keep(t.page, "after", "move");
  const changed = await t.page.evaluate(({ x, y }) => {
    const k = window.__isle.renderer.getPixelRatio();
    const [a, b] = ["before", "after"].map((n) => window.__kept[n].getContext("2d").getImageData(Math.round((x - 8) * k), Math.round((y - 12) * k), Math.round(16 * k), Math.round(16 * k)).data);
    let far = 0;
    for (let p = 0; p < a.length; p += 4) if (Math.abs(a[p] - b[p]) + Math.abs(a[p + 1] - b[p + 1]) + Math.abs(a[p + 2] - b[p + 2]) > 60) far++;
    return far / (a.length / 4);
  }, spot);
  console.log(`    ${name}: ${(changed * 100).toFixed(0)}% of the corner's pixels changed`);
  assert.ok(changed > 0.2, `${name}: the settlement is not drawn (${changed})`);
  clean(t.errors, name);
  await t.close();
});

add("a context that never returns", async (name) => {
  const t = await open();
  await table(t.page);
  await t.page.evaluate(() => {
    const i = window.__isle;
    i.applyPose({ ...i.pose(), zoom: 1.7, tx: 0.8, tz: 0.5, azimuth: 0.4 });
    i.wake();
  });
  await settle(t.page);
  await keep(t.page, "before", "spare");
  const eye = await t.page.evaluate(() => window.__isle.pose());
  await t.page.evaluate(() => { window.__first = window.__isle; return window.__loss.lose(); });
  await t.page.waitForFunction(() => window.__isle !== window.__first, null, { timeout: CONTEXT_WAIT_MS + 15_000 });
  assert.equal(await t.page.locator("canvas").count(), 1, `${name}: one canvas`);
  assert.equal(await t.page.evaluate(() => window.__loss.gl().isContextLost()), false, `${name}: the new context is live`);
  await t.page.waitForFunction(() => window.__isle.landReady && window.__isle.renders > 0);
  await returned(t.page, name);
  await keep(t.page, "after", "spare");
  await same(t.page, `${name}, new renderer`);
  const now = await t.page.evaluate(() => window.__isle.pose());
  for (const k of Object.keys(eye)) assert.ok(Math.abs(eye[k] - now[k]) < 1e-3, `${name}: the eye's ${k} went from ${eye[k]} to ${now[k]}`);
  // The new one also comes back from an ordinary loss.
  await cycle(t.page);
  await returned(t.page, `${name}, then a loss that returns`);
  await keep(t.page, "after");
  await same(t.page, `${name}, then a loss that returns`);
  // A second one that stays away: the note, over a table that plays.
  await t.page.evaluate(() => window.__loss.lose());
  await t.page.getByText("3D view unavailable").waitFor({ timeout: CONTEXT_WAIT_MS + 15_000 });
  const seq = await t.page.evaluate(() => window.__emberisle.getState().state.seq);
  await t.page.getByRole("button", { name: "Roll", exact: true }).click();
  await t.page.waitForFunction((n) => window.__emberisle.getState().state.seq > n, seq);
  assert.equal(await t.page.getByTestId("table-recovery").count(), 0, `${name}: the table did not crash`);
  clean(t.errors, name, /3D view unavailable/);
  await t.close();
});

try {
  for (const [name, run] of cases) {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) continue;
    const t0 = Date.now();
    try {
      await run(name);
      results.push(true);
      console.log(`ok   ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    } catch (e) {
      results.push(false);
      console.log(`FAIL ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s): ${e.message}`);
    }
  }
} finally {
  await browser.close();
  await vite.close();
}
if (!results.length || results.includes(false)) process.exit(1);
console.log("context-loss-prove ok");
