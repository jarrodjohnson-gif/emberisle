// #3177: a new board uses the shader programs the last one compiled. On the full board at 390x844, in one page:
// - after the first board, 6 new games, a fog reveal and the way back to the title each compile at most 8 programs (they
//   compiled 35 to 38, in one long freeze), and draw no error;
// - nothing piles up: games 1 and 2, dealt again after all of that, read the programs, geometries and textures they read
//   the first time, and look the same to the pixel;
// - whatever draws a shadow has normals. three builds a second depth program for a shape without them, but only when it is
//   drawn right after a batched one, so the count above would depend on the order of the draws (#3480);
// - a graphics context lost while the old board's materials wait, and given back, leaves the same board and the same counts;
// - a renderer disposed while they wait lets go of every one.
// A program's compile is counted at linkProgram. The sea's visitors keep a clock of their own, so they stay hidden.
// Run: npm run board-programs-prove. Port from VITE_PORT, default 8477.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8477;
const MOST = 8;
const GAMES = 6;

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// Runs in the page before anything else.
const helpers = () => {
  localStorage.setItem("emberisle-jelly", "full");
  localStorage.setItem("emberisle-water", "simple");
  const proto = WebGL2RenderingContext.prototype;
  const { linkProgram } = proto;
  let links = 0;
  proto.linkProgram = function (p) {
    links++;
    return linkProgram.call(this, p);
  };
  const until = async (ok, what) => {
    for (const t0 = performance.now(); !ok(); await new Promise((r) => setTimeout(r, 30))) if (performance.now() - t0 > 90_000) throw new Error(what);
  };
  const games = [];
  const pictures = [];
  // One frame of the renderer's own loop at a held clock, as pixels.
  const picture = () => {
    const i = window.__isle;
    const { lastFrame } = i;
    i.clock.getElapsed = () => 500;
    i.clock.getDelta = () => 0;
    try {
      // Twice: a frame's pose can follow the one before it.
      for (let k = 0; k < 2; k++) {
        i.wake();
        i.lastFrame = 0;
        i.dropFence();
        const { renders } = i;
        i.tick();
        if (i.renders === renders) throw new Error("the held frame was not drawn");
      }
      const from = i.renderer.domElement;
      const c = Object.assign(document.createElement("canvas"), { width: from.width, height: from.height });
      const at = c.getContext("2d");
      at.drawImage(from, 0, 0);
      return at.getImageData(0, 0, c.width, c.height).data;
    } finally {
      delete i.clock.getElapsed;
      delete i.clock.getDelta;
      i.lastFrame = lastFrame;
    }
  };
  window.__boards = {
    // The board of the state now shown is whole, drawn and still: its counts, and the programs compiled since `mark`.
    whole: async (mark) => {
      const i = window.__isle;
      const { info } = i.renderer;
      await until(() => i.landReady && i.shore && i.lastState === (window.__emberisle.getState().state ?? i.lastState), "the board never came");
      for (const g of [i.oceanLife.group, i.oceanLife.fish]) g.visible = false;
      const read = () => JSON.stringify({ programs: info.programs.length, geometries: info.memory.geometries, textures: info.memory.textures });
      let was = "", from = i.renders;
      const still = () => until(() => {
        i.wake();
        if (i.renders < from + 3) return false;
        const same = read() === was && !i.glide && !i.landings.length && !i.refitDue && !i.walk && !i.dust.active;
        [was, from] = [read(), i.renders];
        return same;
      }, "the counts never held still");
      await still();
      const compiled = links - mark;
      // Then with everything drawn, in view or not: a puff of smoke that shows up now and then would be counted in one game
      // and not in the next.
      const shown = [];
      for (const g of [i.land, i.living]) g.traverse((o) => shown.push([o, o.visible, o.frustumCulled]));
      const { update } = i.appearance;
      i.appearance.update = (...a) => {
        update.apply(i.appearance, a);
        for (const [o] of shown) o.visible = !(o.frustumCulled = false);
      };
      [was, from] = ["", i.renders];
      try {
        await still();
      } finally {
        delete i.appearance.update;
        for (const [o, visible, culled] of shown) [o.visible, o.frustumCulled] = [visible, culled];
      }
      return { compiled, ...JSON.parse(was) };
    },
    // The shapes in the shadow pass, and those of them without normals. The frame-share mesh casts only inside a frame.
    casters: () => {
      const all = [];
      window.__isle.scene.traverse((o) => o.isMesh && (o.castShadow || o.name === "frame-share") && all.push(o));
      return { all: all.length, hook: all.some((o) => o.name === "frame-share"), bare: all.filter((o) => !o.geometry.attributes.normal).map((o) => o.name || o.type) };
    },
    links: () => links,
    // Deals a new game, or shows game `again` as it was dealt.
    game: (again) => {
      const g = window.__emberisle;
      if (again) return g.setState({ state: games[again - 1] });
      g.getState().startHotseat(3);
      games.push(g.getState().state);
    },
    veil: (on) => {
      const g = window.__emberisle;
      const { state } = g.getState();
      g.setState({ state: { ...state, hexes: state.hexes.map((h, k) => (k < 2 ? { ...h, veiled: on ? true : undefined } : h)) } });
    },
    keep: () => pictures.push(picture()) - 1,
    // The share of pixels that differ by more than 8 of 255, and how many colours there are (a blank picture has a handful).
    diff: (a, b) => {
      const [p, q] = [pictures[a], pictures[b]];
      if (p.length !== q.length) return { far: 1, colours: 0 };
      const colours = new Set();
      let far = 0;
      for (let k = 0; k < p.length; k += 4) {
        if ([0, 1, 2].some((c) => Math.abs(p[k + c] - q[k + c]) > 8)) far++;
        colours.add((q[k] >> 4) * 256 + (q[k + 1] >> 4) * 16 + (q[k + 2] >> 4));
      }
      return { far: far / (p.length / 4), colours: colours.size };
    },
    loseAndReturn: async () => {
      const gl = window.__isle.renderer.getContext();
      const ext = gl.getExtension("WEBGL_lose_context");
      const heard = (type) => new Promise((done) => gl.canvas.addEventListener(type, () => setTimeout(done, 0), { once: true }));
      const gone = heard("webglcontextlost");
      ext.loseContext();
      await gone;
      const back = heard("webglcontextrestored");
      // Two faults of a lost context that are #3111's: a frame drawn while it was away leaves a fence that never signals, and
      // three forgets the colour behind the sea. Put right here before the next frame, so this reads the board's own materials.
      gl.canvas.addEventListener("webglcontextrestored", () => {
        const i = window.__isle;
        i.fence = null;
        i.renderer.setClearColor(i.scene.fog.color, 1);
      }, { once: true });
      ext.restoreContext();
      await back;
    },
  };
};

let code = 0;
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(helpers);
  const page = await ctx.newPage();
  page.setDefaultTimeout(120_000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => (m.type() === "error" || /INVALID_|does not belong/.test(m.text())) && errors.push(m.text()));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.landReady);
  assert.equal(await page.evaluate(() => window.__isle.lite), false, "this is the full board");

  const change = async (name, act, arg) => {
    const r = await page.evaluate(async ([act, arg]) => {
      const mark = window.__boards.links();
      if (act === "title") window.__emberisle.getState().goTitle();
      else window.__boards[act](arg);
      return window.__boards.whole(mark);
    }, [act, arg]);
    console.log(`    ${name}: ${JSON.stringify(r)}`);
    return r;
  };
  const few = (name, r) => assert.ok(r.compiled <= MOST, `${name}: compiled ${r.compiled} programs, at most ${MOST}`);
  const counts = ({ programs, geometries, textures }) => ({ programs, geometries, textures });
  const keep = () => page.evaluate(() => window.__boards.keep());
  const alike = async (name, a, b) => {
    const d = await page.evaluate(([a, b]) => window.__boards.diff(a, b), [a, b]);
    console.log(`    ${name}: ${JSON.stringify(d)}`);
    assert.ok(d.colours >= 40, `${name}: the picture is blank`);
    assert.ok(d.far <= 0.001, `${name}: the picture changed: ${JSON.stringify(d)}`);
  };

  const first = await page.evaluate(() => window.__boards.whole(0));
  console.log(`    the title's board: ${JSON.stringify(first)}`);
  assert.ok(first.compiled > MOST, "the first board compiles its programs, so the count works");
  const dressed = async (name) => {
    const c = await page.evaluate(() => window.__boards.casters());
    assert.ok(c.hook && c.all > 5, `${name}: the shadow pass was read: ${JSON.stringify(c)}`);
    assert.deepEqual(c.bare, [], `${name}: every shape in the shadow pass has normals`);
  };
  await dressed("the title's board");
  const dealt = [], looks = [];
  for (let game = 1; game <= GAMES; game++) {
    const r = await change(`game ${game}`, "game");
    few(`game ${game}`, r);
    await dressed(`game ${game}`);
    dealt.push(counts(r));
    looks.push(await keep());
  }
  few("fog down", await change("fog down", "veil", true));
  few("a fog reveal", await change("a fog reveal", "veil", false));
  few("back to the title", await change("back to the title", "title"));
  await dressed("back to the title");
  console.log("ok  every shape in the shadow pass has normals, so none gets a depth program of its own");
  console.log(`ok  each new board after the first compiles at most ${MOST} programs`);

  await change("a game after the title", "game");
  for (const game of [1, 2]) {
    const r = await change(`game ${game} again`, "game", game);
    few(`game ${game} again`, r);
    assert.deepEqual(counts(r), dealt[game - 1], `game ${game} again: the counts are what they were`);
    await alike(`game ${game} again`, looks[game - 1], await keep());
  }
  console.log("ok  nothing piles up, and the same deal looks the same");

  assert.deepEqual(errors, [], "page errors");

  // The old board's materials wait from the change until the new board has drawn: the context goes in between.
  const waiting = await page.evaluate(async () => {
    window.__boards.game(1);
    const n = window.__isle.spent.size;
    await window.__boards.loseAndReturn();
    return n;
  });
  assert.ok(waiting > 0, "the old board's materials were waiting when the context went");
  const lost = await page.evaluate(() => window.__boards.whole(window.__boards.links()));
  console.log(`    game 1 after a lost context: ${JSON.stringify(lost)}`);
  assert.equal(await page.evaluate(() => window.__isle.spent.size), 0, "after a lost context the old materials went");
  await alike("game 1 after a lost context", looks[0], await keep());
  const next = await change("game 2 after it", "game", 2);
  few("game 2 after a lost context", next);
  await alike("game 2 after a lost context", looks[1], await keep());
  console.log("ok  a lost context leaves nothing stale");

  const left = await page.evaluate(() => {
    window.__boards.game(1);
    const i = window.__isle;
    const held = [...i.spent];
    let told = 0;
    for (const m of held) m.addEventListener("dispose", () => told++);
    i.dispose();
    return { held: held.length, told, size: i.spent.size };
  });
  console.log(`    disposed while they wait: ${JSON.stringify(left)}`);
  assert.ok(left.held > 0 && left.told === left.held && left.size === 0, "a disposed renderer lets go of every waiting material");
  console.log("ok  a disposed renderer keeps nothing");
  // three frees the lost context's own buffers late, with a warning (#3111). Any other error counts.
  assert.deepEqual(errors.filter((e) => !/delete\w*: object does not belong to this context/.test(e)), [], "page errors");
  console.log("board-programs-prove: PASS");
} catch (e) {
  console.error(e.message ?? e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
