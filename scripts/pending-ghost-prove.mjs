// #3291: a spot picked by touch shows what Place will put there, before Place. In a practice game at 390x844 and 844x390,
// with real taps:
// - a tapped corner holds one ghost: the seat's outpost, see-through, on that corner's screen point; the pixels there turn
//   toward the seat's colour, and the Pips hint keeps clear of it. A second corner moves it, and Cancel removes it;
// - a tapped path spot holds a see-through path along that edge;
// - Place removes the ghost, and the real piece stands exactly where the ghost stood, in the same shape and size;
// - in a wayfarer move only the tapped tile fills, and its number is untouched;
// - the ghost pops up from a smaller size, and under reduced motion it is full size at once;
// - a ghost is never a pick target.
// Zero console errors. Run: npm run pending-ghost-prove
import { mkdirSync } from "node:fs";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8291;
const STEP_MS = 60_000;
const OUT = process.env.PROOF_ARTIFACT_DIR || "test-results/pending-ghost";
mkdirSync(OUT, { recursive: true });
const fails = [], errors = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// Everything the checks read about the ghost: its kind and spot, the passes that paint, its shape's screen box and its size.
const readGhost = (page) =>
  page.evaluate(() => {
    const isle = window.__isle;
    const all = [];
    isle.scene.traverse((o) => o.name === "pending-ghost" && all.push(o));
    if (all.length !== 1) return { count: 0, holders: all.length };
    const g = all[0];
    g.updateMatrixWorld(true);
    const painted = g.children.filter((m) => m.visible && m.material.colorWrite);
    const xs = [], ys = [];
    const v = g.position.clone();
    for (const m of painted) {
      const p = m.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
        const s = isle.screenAt(v.x, v.y, v.z);
        xs.push(s.x);
        ys.push(s.y);
      }
    }
    const m = painted[0];
    m?.geometry.computeBoundingBox();
    const b = m?.geometry.boundingBox;
    return {
      count: painted.length,
      kind: g.userData.kind,
      id: g.userData.id,
      color: g.userData.color,
      at: g.position.toArray(),
      turn: g.rotation.y,
      scale: g.scale.x,
      on: isle.screenAt(...g.position.toArray()),
      seeThrough: painted.every((p) => p.material.transparent && p.material.opacity >= 0.3 && p.material.opacity <= 0.9),
      size: b && [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z],
      box: xs.length ? { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) } : null,
      pickable: isle.pickables.some((o) => o === g || g.children.includes(o)),
    };
  });

// Waits until the board has drawn twice since now, so a capture shows the state the page is in.
const drawn = async (page) => {
  const from = await page.evaluate(() => (window.__isle.wake(), window.__isle.renders));
  await page.waitForFunction((n) => window.__isle.renders >= n + 2, from, { timeout: STEP_MS });
};
// The mean colour of a 3x3 CSS pixel square round each point, read from a copy of the drawn frame: a screenshot can leave out
// the board canvas (#2059).
const colours = async (page, points) => {
  await page.evaluate(() => {
    if (window.__frame) return;
    const isle = window.__isle, gl = isle.renderer.domElement, copy = (window.__frame = document.createElement("canvas"));
    const render = isle.composer.render.bind(isle.composer);
    isle.composer.render = (...a) => {
      render(...a);
      [copy.width, copy.height] = [gl.width, gl.height];
      copy.getContext("2d").drawImage(gl, 0, 0);
    };
  });
  await drawn(page);
  return page.evaluate((points) => {
    const c = window.__frame, k = c.width / innerWidth;
    return points.map((p) => {
      const d = c.getContext("2d").getImageData(Math.round((p.x - 1) * k), Math.round((p.y - 1) * k), Math.round(3 * k), Math.round(3 * k)).data;
      return [0, 1, 2].map((ch) => { let sum = 0; for (let i = ch; i < d.length; i += 4) sum += d[i]; return Math.round((sum * 4) / d.length); });
    });
  }, points);
};
const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// Legal spots of a kind, nearest the island's middle first, on open board (nothing of the HUD over them).
const spots = (page, kind) =>
  page.evaluate((kind) => {
    const isle = window.__isle, hi = window.__emberisle.getState().highlights();
    return hi[kind]
      .map((id) => ({ id, r: Math.hypot(isle.cueAt(id).x, isle.cueAt(id).z), ...isle.screenOf(id) }))
      .filter((p) => document.elementFromPoint(p.x, p.y) === isle.renderer.domElement)
      .sort((a, b) => a.r - b.r || (a.id < b.id ? -1 : 1));
  }, kind);
const tap = async (page, p) => {
  await page.touchscreen.tap(p.x, p.y);
  await page.waitForFunction((id) => window.__emberisle.getState().pendingPlace?.id === id, p.id, { timeout: STEP_MS });
  await page.waitForFunction(() => performance.now() > window.__isle.busyUntil - 500, null, { timeout: STEP_MS });
};
const settled = (page) => page.waitForFunction(() => { const i = window.__isle; return i.lastSeq === window.__emberisle.getState().state.seq && i.landReady && !i.refitDue && !i.glide && !i.landings.length; }, null, { timeout: STEP_MS });
// The piece the board draws at a key, as readGhost reads the ghost.
const piece = (page, key) =>
  page.evaluate((key) => {
    const o = window.__isle.pieces.children.find((o) => o.userData.key === key);
    if (!o) return null;
    o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox;
    return { at: [o.position.x, o.userData.restY, o.position.z], turn: o.rotation.y, size: [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z] };
  }, key);
const same = (g, p) => !!g.at && !!p && [...g.at, g.turn, ...g.size].every((v, i) => near(v, [...p.at, p.turn, ...p.size][i], 1e-4));

async function run(width, height) {
  const tag = `${width}x${height}`;
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle, null, { timeout: STEP_MS });
  // One island on every run: the deal's seed is drawn from Math.random while the game starts.
  await page.evaluate(() => {
    const random = Math.random;
    Math.random = () => 3291 / 1e9;
    try { window.__emberisle.getState().startAi(); } finally { Math.random = random; }
  });
  // Roll off until this seat places first or its turn comes; then the bots wait.
  for (;;) {
    const mine = await (await page.waitForFunction(() => {
      const s = window.__emberisle.getState(), st = s.state;
      if (!st || st.current !== s.localId) return false;
      return st.phase === "rollOff" ? "roll" : st.phase === "setupSettle" ? "place" : false;
    }, null, { timeout: 90_000 })).jsonValue();
    if (mine === "place") break;
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    await page.waitForFunction(() => { const s = window.__emberisle.getState(); return s.state.phase !== "rollOff" || s.state.current !== s.localId; }, null, { timeout: STEP_MS });
  }
  await page.evaluate(() => window.__emberisle.setState({ runBots: () => {} }));
  await settled(page);
  await page.waitForFunction(() => !document.querySelector('[data-testid="banner"], [data-testid="bot-moment"], [data-testid="turn-moment"]'), null, { timeout: STEP_MS });
  const seat = await page.evaluate(() => { const s = window.__emberisle.getState(); return s.state.players.find((p) => p.id === s.localId).color; });
  check(`${tag}: no ghost before a tap`, (await readGhost(page)).count === 0);

  // 1. A corner.
  const [a, b] = await spots(page, "vertices");
  // A slope of an outpost's roof on corner a, which both views see.
  const roof = await page.evaluate((id) => { const { x, y, z } = window.__isle.cueAt(id); return window.__isle.screenAt(x + 0.07, y + 0.31, z); }, a.id);
  const [bare] = await colours(page, [roof]);
  await tap(page, a);
  let g = await readGhost(page);
  check(`${tag}: a tapped corner shows one see-through outpost in the seat's colour`, g.count === 1 && g.kind === "outpost" && g.id === a.id && g.color === seat && g.seeThrough, { kind: g.kind, color: g.color, seat });
  check(`${tag}: it stands on the corner's screen point, full size`, !!g.on && near(g.on.x, a.x, 1) && near(g.on.y, a.y, 1) && g.scale === 1, { on: g.on, corner: { x: a.x, y: a.y }, scale: g.scale });
  check(`${tag}: it is never a pick target`, g.pickable === false);
  const [ghosted] = await colours(page, [roof]);
  const [before, after] = [bare, ghosted].map((c) => Math.round(apart(c, rgb(seat))));
  check(`${tag}: the pixels there turn toward the seat's colour`, before - after >= 60 && after <= 110, { bare, ghosted, seat: rgb(seat), before, after });
  const hint = await page.getByTestId("setup-pip-hint").boundingBox();
  check(`${tag}: the Pips hint sits above the outpost, not on it`, !!g.box && !!hint && hint.y + hint.height <= g.box.top, { hintBottom: hint && hint.y + hint.height, outpostTop: g.box?.top });
  await page.screenshot({ path: `${OUT}/${tag}-corner.png` });

  // 2. Another corner, then Cancel.
  await tap(page, b);
  g = await readGhost(page);
  check(`${tag}: another corner moves it there`, g.count === 1 && g.id === b.id && near(g.on.x, b.x, 1) && near(g.on.y, b.y, 1), { on: g.on, corner: { x: b.x, y: b.y } });
  await page.getByTestId("place-cancel").tap();
  await page.waitForFunction(() => !window.__emberisle.getState().pendingPlace, null, { timeout: STEP_MS });
  check(`${tag}: Cancel removes it`, (await readGhost(page)).count === 0);
  const glow = await page.evaluate((id) => window.__isle.marks.children.find((m) => m.userData.id === id && m.userData.baseGlow !== undefined).material.emissiveIntensity, b.id);
  check(`${tag}: and that corner's ring glows again`, glow > 0.5, glow);

  // 3. Place it, then a path.
  await tap(page, a);
  g = await readGhost(page);
  await page.getByTestId("place-chip").tap();
  await page.waitForFunction(() => window.__emberisle.getState().state.phase === "setupRoad", null, { timeout: STEP_MS });
  check(`${tag}: Place removes the ghost`, (await readGhost(page)).count === 0);
  check(`${tag}: the real outpost stands where the ghost stood, in its shape`, same(g, await piece(page, `v:${a.id}`)));
  await settled(page);
  const [road] = await spots(page, "edges");
  await tap(page, road);
  g = await readGhost(page);
  const edge = await page.evaluate((id) => { const s = window.__emberisle.getState().state, e = s.edges.find((e) => e.id === id), [p, q] = [e.va, e.vb].map((v) => s.vertices.find((x) => x.id === v)); return { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2, dx: q.x - p.x, dz: q.z - p.z }; }, road.id);
  const span = Math.hypot(edge.dx, edge.dz);
  const along = g.at ? Math.abs((Math.sin(g.turn) * edge.dx + Math.cos(g.turn) * edge.dz) / span) : 0;
  check(`${tag}: a tapped path spot shows one see-through path along that edge`, g.count === 1 && g.kind === "path" && g.id === road.id && g.color === seat && g.seeThrough && near(g.at[0], edge.x, 1e-4) && near(g.at[2], edge.z, 1e-4) && along > 0.9999 && g.size[2] > span * 0.8 && g.size[2] <= span, { along, length: g.size?.[2], span });
  await page.screenshot({ path: `${OUT}/${tag}-path.png` });
  await page.getByTestId("place-chip").tap();
  await page.waitForFunction((id) => !!window.__emberisle.getState().state.edges.find((e) => e.id === id).path, road.id, { timeout: STEP_MS });
  check(`${tag}: the real path lies where the ghost lay, in its shape`, (await readGhost(page)).count === 0 && same(g, await piece(page, `e:${road.id}`)));

  // 4. The wayfarer: the same table on a turn where this seat has rolled a 7.
  await page.evaluate(() => {
    const store = window.__emberisle, s = structuredClone(store.getState().state);
    Object.assign(s, { phase: "robber", current: store.getState().localId, seq: s.seq + 1 });
    store.setState({ state: s, buildMode: "none", banner: null, toast: null, error: null });
  });
  await settled(page);
  const [tile, other] = await spots(page, "hexes");
  // Beside each tile's number, and on it.
  const points = await page.evaluate((ids) => ids.flatMap((id) => { const i = window.__isle, { x, y, z } = i.cueAt(id); return [i.screenAt(x + 0.5, y, z), i.screenAt(x, y, z)]; }), [tile.id, other.id]);
  // The path placed above still spreads its landing ring (#3237) over these tiles.
  await page.waitForFunction(() => !window.__isle.ripple.active, null, { timeout: STEP_MS });
  const plain = await colours(page, points);
  await tap(page, tile);
  g = await readGhost(page);
  check(`${tag}: a tapped wayfarer tile gets one soft fill`, g.count === 1 && g.kind === "tile" && g.id === tile.id && g.seeThrough);
  const filled = await colours(page, points);
  const moved = plain.map((c, i) => Math.round(apart(c, filled[i])));
  check(`${tag}: only that tile fills, and its number stays as it was`, moved[0] >= 15 && moved[1] <= 8 && moved[2] <= 8 && moved[3] <= 8, { tile: moved[0], number: moved[1], otherTile: moved[2], otherNumber: moved[3] });
  await page.screenshot({ path: `${OUT}/${tag}-tile.png` });
  await page.evaluate(() => window.__emberisle.getState().setPendingPlace(null));

  // 5. The pop, read in the same task as the pick, before any frame.
  await page.evaluate(() => {
    const store = window.__emberisle, s = structuredClone(store.getState().state);
    Object.assign(s, { phase: "setupSettle", seq: s.seq + 1 });
    store.setState({ state: s });
  });
  await settled(page);
  const first = (id) => page.evaluate((id) => {
    const store = window.__emberisle.getState();
    store.setPendingPlace(null);
    store.setPendingPlace({ kind: "vertex", id });
    return window.__isle.scene.getObjectByName("pending-ghost")?.scale.x ?? null;
  }, id);
  const [c] = await spots(page, "vertices");
  const moving = await first(c.id);
  check(`${tag}: with motion it starts smaller`, moving !== null && moving > 0.3 && moving < 0.95, moving);
  await page.waitForFunction(() => window.__isle.scene.getObjectByName("pending-ghost")?.scale.x === 1, null, { timeout: 10_000 }).then(() => check(`${tag}: and reaches full size`, true), () => check(`${tag}: and reaches full size`, false));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(() => matchMedia("(prefers-reduced-motion: reduce)").matches, null, { timeout: STEP_MS });
  const still = await first(c.id);
  check(`${tag}: under reduced motion it is full size at once`, still === 1, still);
  await ctx.close();
}

try {
  for (const [w, h] of [[390, 844], [844, 390]]) await run(w, h);
  check("zero console errors", errors.length === 0, errors);
} catch (e) {
  console.error(e);
  fails.push("the run itself");
} finally {
  await browser.close();
  await vite.close();
}
if (fails.length) {
  console.error(`pending-ghost-prove: ${fails.length} failed: ${fails.join("; ")}`);
  process.exit(1);
}
console.log("pending-ghost-prove: ok");
