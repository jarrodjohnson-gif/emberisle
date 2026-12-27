// #590: ivory path markers keep a non-pickable dark boundary on grain and waste, including reduced motion.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8156;
const OUT = process.env.PROOF_ARTIFACT_DIR || "test-results/legal-edge";
const fails = [], errors = [], records = [];
const check = (name, ok, data) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) fails.push(name);
};
const inside = (p, i, width, height) => p.x >= i.left && p.y >= i.top && p.x <= width - i.right && p.y <= height - i.bottom;
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const luminance = (rgb) => rgb.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
// #3227: a path armed in the main phase, for each seat colour, with legal edges beside clay, grain, timber and wool. On the
// side of each such edge the marks are read in the drawn frame, across the outline and the bar, and compared with the same
// pixels of a frame drawn without marks: the outline or the bar must reach 3:1. A mark hidden by a tree changes nothing there.
async function everyLand(vite, start) {
  const LANDS = ["timber", "clay", "grain", "wool"];
  const { worldOfHex } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction, legalRoads } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  const { chooseBotAction } = await vite.ssrLoadModule("/src/lib/game/ai.ts");
  const { PLAYER_COLORS } = await vite.ssrLoadModule("/src/lib/game/types.ts");
  let state = start;
  while (state.phase !== "roll") {
    const next = applyAction(state, state.current, chooseBotAction(state, state.current));
    assert.equal(next.error, undefined);
    state = next.state;
  }
  Object.assign(state, { phase: "main", dice: [3, 4] });
  const me = state.players.find((p) => p.id === state.current);
  Object.assign(me.resources, { timber: 4, clay: 4 });
  const vertices = new Map(state.vertices.map((v) => [v.id, v])), terrains = new Map(state.hexes.map((h) => [h.id, h.terrain]));
  const landsOf = (id) => {
    const e = state.edges.find((x) => x.id === id), a = vertices.get(e.va), b = vertices.get(e.vb);
    return a.hexes.filter((h) => b.hexes.includes(h)).map((h) => terrains.get(h));
  };
  const missing = () => LANDS.filter((l) => !legalRoads(state, me.id).some((id) => landsOf(id).includes(l)));
  for (let n = 0; missing().length && n < 6; n++) state.edges.find((e) => e.id === legalRoads(state, me.id)[0]).path = me.id;
  assert.deepEqual(missing(), [], "legal edges beside all four lands");
  const centers = Object.fromEntries(state.hexes.map((h) => [h.id, worldOfHex(h)]));

  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, reducedMotion: "reduce" })).newPage();
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => { localStorage.setItem("emberisle-water", "simple"); localStorage.setItem("emberisle-jelly", "full"); });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle, null, { timeout: STEP_MS });
  await page.evaluate((state) => {
    const g = window.__emberisle, start = g.getState().startHotseat;
    g.setState({ seatCount: 4, startHotseat: (count) => { start(count); g.setState({ state, localId: state.current, banner: null, error: null }); } });
  }, state);
  await page.getByRole("button", { name: "Pass and play", exact: true }).click();
  // A capture of the board after `n` new frames, with the marks shown or hidden.
  const capture = async (visible) => {
    await page.evaluate((visible) => { const i = window.__isle; i.marks.visible = visible; window.__from = i.renders; i.wake(); }, visible);
    await page.waitForFunction(() => window.__isle.renders >= window.__from + 2, null, { timeout: STEP_MS });
    return (await page.screenshot()).toString("base64");
  };
  for (const [n, color] of PLAYER_COLORS.entries()) {
    // The seat to act wears each colour in turn, so every colour is read on the same edges.
    const seq = state.seq + n + 1;
    await page.evaluate(({ color, seq }) => {
      const g = window.__emberisle, s = structuredClone(g.getState().state), me = s.players.find((p) => p.id === s.current), was = me.color;
      const other = s.players.find((p) => p.color === color);
      other.color = was;
      me.color = color;
      s.seq = seq;
      g.setState({ state: s, buildMode: "none", banner: null });
    }, { color, seq });
    await page.waitForFunction((seq) => { const i = window.__isle; return i.lastSeq === seq && i.landReady && !i.refitDue && !i.glide; }, seq, { timeout: STEP_MS });
    await page.evaluate(() => window.__emberisle.getState().setBuildMode("path"));
    await page.waitForFunction(() => { const legal = window.__emberisle.getState().highlights().edges.length; return legal > 0 && window.__isle.marks.children.filter((m) => m.userData.kind === "edge" && m.visible).length === legal; }, null, { timeout: STEP_MS });
    const spots = await page.evaluate(({ centers, LANDS }) => {
      const i = window.__isle, s = window.__emberisle.getState().state, out = [];
      for (const m of i.marks.children.filter((m) => m.userData.kind === "edge" && m.visible)) {
        const e = s.edges.find((e) => e.id === m.userData.id), a = s.vertices.find((v) => v.id === e.va), b = s.vertices.find((v) => v.id === e.vb);
        const span = Math.hypot(b.x - a.x, b.z - a.z), along = { x: (b.x - a.x) / span, z: (b.z - a.z) / span };
        for (const h of s.hexes.filter((h) => a.hexes.includes(h.id) && b.hexes.includes(h.id) && LANDS.includes(h.terrain))) {
          const c = centers[h.id], side = Math.sign((c.x - m.position.x) * along.z - (c.z - m.position.z) * along.x);
          const line = (across, y) => [-0.25, -0.15, -0.05, 0.05, 0.15, 0.25].map((t) => i.screenAt(m.position.x + along.x * t * span + along.z * side * across, m.position.y + y, m.position.z + along.z * t * span - along.x * side * across));
          // Lines along the bar's half on this land and over its outline, at the top of the marks and at the ground.
          out.push({ edge: e.id, land: h.terrain, lines: [line(0.04, 0.034), ...[0.1, 0.12].flatMap((d) => [line(d, 0.033), line(d, -0.035)])] });
        }
      }
      return out;
    }, { centers, LANDS });
    const [shown, hidden] = [await capture(true), await capture(false)];
    await capture(true);
    writeFileSync(join(OUT, `every-land-${n}.png`), Buffer.from(shown, "base64"));
    const read = await page.evaluate(async ({ shown, hidden, spots }) => {
      const [on, off] = await Promise.all([shown, hidden].map(async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width; canvas.height = image.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        return (p) => [...ctx.getImageData(Math.round((p.x * image.width) / innerWidth), Math.round((p.y * image.height) / innerHeight), 1, 1).data].slice(0, 3);
      }));
      return spots.map(({ edge, land, lines }) => ({ edge, land, lines: lines.map((line) => [line.map(on), line.map(off)]) }));
    }, { shown, hidden, spots });
    const ratio = ([on, off]) => { const [a, b] = [on, off].map((xs) => median(xs.map(luminance))); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
    for (const land of LANDS) {
      const rows = read.filter((r) => r.land === land).map((r) => ({ edge: r.edge, best: +Math.max(...r.lines.map(ratio)).toFixed(2) }));
      check(`armed path ${color} on ${land}: every legal edge reaches 3:1`, rows.length > 0 && rows.every((r) => r.best >= 3), rows);
    }
  }
  await browser.close();
  browser = undefined;
}

let browser, browserVersion;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
try {
  await vite.listen();
  const { createGame, worldOfHex } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction, legalSettle } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  const { RIM } = await vite.ssrLoadModule("/src/lib/scene/palette.ts");
  // Real rules actions with controlled roll-off dice; no browser clock or rendering policy is changed.
  const fixture = (leadId) => {
    let state = createGame({ seed: 590, humans: ["Ember", "Tide", "Dune", "Violet"].map(name => ({ name })), bots: 0 });
    const rolls = Object.fromEntries(state.players.filter(p => p.id !== leadId).map((p, i) => [p.id, i + 1]));
    rolls[leadId] = 6;
    let die = 1;
    const descriptor = Object.getOwnPropertyDescriptor(crypto, "getRandomValues");
    try {
      Object.defineProperty(crypto, "getRandomValues", { configurable: true, value: (buffer) => { buffer.fill(die - 1); return buffer; } });
      for (let n = 0; state.phase === "rollOff" && n < 12; n++) {
        die = rolls[state.current];
        const next = applyAction(state, state.current, { type: "roll" });
        assert.equal(next.error, undefined);
        state = next.state;
      }
    } finally {
      if (descriptor) Object.defineProperty(crypto, "getRandomValues", descriptor);
      else delete crypto.getRandomValues;
    }
    assert.equal(state.phase, "setupSettle");
    assert.equal(state.current, leadId);
    const terrains = new Map(state.hexes.map(h => [h.id, h.terrain]));
    const vertex = state.vertices.filter(v => v.hexes.some(id => terrains.get(id) === "grain") && v.hexes.some(id => terrains.get(id) === "waste"))
      .sort((a, b) => a.x * a.x + a.z * a.z - b.x * b.x - b.z * b.z)[0];
    assert.ok(vertex && legalSettle(state, leadId, true).includes(vertex.id));
    return { state, vertexId: vertex.id, centers: Object.fromEntries(state.hexes.map(h => [h.id, worldOfHex(h)])) };
  };
  const fixtures = Object.fromEntries(["p0", "p1", "p2", "p3"].map(id => [id, fixture(id)]));
  mkdirSync(OUT, { recursive: true });
  const waitPaint = async (page) => {
    const expected = await page.evaluate(() => { const s = window.__emberisle.getState().state; return { seq: s.seq, seed: s.seed }; });
    await page.waitForFunction(({ seq, seed }) => {
      const i = window.__isle;
      return i?.lastSeq === seq && i.__edgePaint?.seq === seq && i.__edgePaint?.seed === seed && i.landReady && !i.refitDue && !i.glide;
    }, expected, { timeout: STEP_MS });
  };
  const cases = [
    ...[false, true].flatMap(reduce => [[430, 932], [390, 844], [844, 390]].map(([width, height]) => ({ width, height, reduce, lead: "p2" }))),
    ...["p0", "p1", "p3"].map(lead => ({ width: 390, height: 844, reduce: true, lead })),
    // #2728: Duo, SE-class and small phones, each with the safe-area insets its device reports (the SE has no notch).
    // 890x626 and 626x890 are left out: the contrast samples there read only the page background (see the issue filed from #2728).
    ...[[678, 466, { top: 44, right: 0, bottom: 20, left: 0 }],
      [466, 678, { top: 0, right: 44, bottom: 20, left: 0 }],
      [890, 626, { top: 0, right: 0, bottom: 20, left: 0 }], [626, 890, { top: 0, right: 0, bottom: 20, left: 0 }], [320, 568, { top: 0, right: 0, bottom: 0, left: 0 }], [568, 320, { top: 0, right: 0, bottom: 0, left: 0 }]]
      .map(([width, height, insets]) => ({ width, height, reduce: false, lead: "p2", insets })),
  ];
  for (const test of cases) {
    const { width, height, reduce, lead, insets } = test, f = fixtures[lead], pale = lead === "p2";
    const tag = `${lead}-${width}x${height}-${reduce ? "reduce" : "motion"}`;
    browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    browserVersion = browser.version();
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: reduce ? "reduce" : "no-preference" });
    try {
      await ctx.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
      const page = await ctx.newPage();
      if (insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
      page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", e => errors.push(String(e)));
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle, null, { timeout: STEP_MS });
      await page.evaluate(({ state }) => {
        const proto = Object.getPrototypeOf(window.__isle), draw = proto.draw;
        // Observe a completed real draw without waking the scene or supplying extra frames.
        proto.draw = function (...args) {
          const seq = this.lastSeq, seed = this.lastState?.seed;
          const result = draw.apply(this, args);
          this.__edgePaint = { seq, seed, renders: this.renders };
          return result;
        };
        const g = window.__emberisle, start = g.getState().startHotseat;
        g.setState({ seatCount: 4, startHotseat: count => {
          start(count);
          g.setState({ state, localId: state.current, banner: null, error: null });
        } });
      }, f);
      await page.getByRole("button", { name: "Pass and play", exact: true }).click();
      await waitPaint(page);
      const corner = await page.evaluate(id => window.__isle.screenOf(id), f.vertexId);
      assert.ok(corner);
      if (insets) check(`${tag}: first corner is inside the safe area`, inside(corner, insets, width, height), { corner });
      await page.touchscreen.tap(corner.x, corner.y);
      await page.waitForFunction(id => window.__emberisle.getState().pendingPlace?.kind === "vertex" && window.__emberisle.getState().pendingPlace?.id === id, f.vertexId, { timeout: STEP_MS });
      await page.getByTestId("place-chip").tap();
      await page.waitForFunction(({ id, lead }) => {
        const s = window.__emberisle.getState().state;
        return s.phase === "setupRoad" && s.current === lead && s.vertices.find(v => v.id === id)?.building?.playerId === lead;
      }, { id: f.vertexId, lead }, { timeout: STEP_MS });
      await waitPaint(page);
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner"]'), null, { timeout: STEP_MS });
      const info = await page.evaluate(({ centers }) => {
        const i = window.__isle, g = window.__emberisle, s = g.getState().state;
        const bars = i.marks.children.filter(m => m.userData.kind === "edge" && m.visible);
        const rim = i.marks.children.find(m => m.userData.kind === "edge-outlines");
        const instances = [];
        if (rim) for (let n = 0; n < rim.count; n++) {
          const matrix = new i.camera.matrixWorld.constructor();
          rim.getMatrixAt(n, matrix);
          const e = matrix.elements;
          instances.push({ x: e[12], y: e[13], z: e[14], width: rim.geometry.parameters.width * Math.hypot(e[0], e[1], e[2]), height: rim.geometry.parameters.height * Math.hypot(e[4], e[5], e[6]), length: rim.geometry.parameters.depth * Math.hypot(e[8], e[9], e[10]) });
        }
        const samples = [];
        const described = bars.map(m => {
          const edge = s.edges.find(e => e.id === m.userData.id), a = s.vertices.find(v => v.id === edge.va), b = s.vertices.find(v => v.id === edge.vb);
          const span = Math.hypot(b.x - a.x, b.z - a.z), along = { x: (b.x - a.x) / span, z: (b.z - a.z) / span }, across = { x: along.z, z: -along.x };
          for (const h of s.hexes.filter(h => a.hexes.includes(h.id) && b.hexes.includes(h.id) && ["grain", "waste"].includes(h.terrain))) {
            const sign = Math.sign((centers[h.id].x - m.position.x) * across.x + (centers[h.id].z - m.position.z) * across.z) || 1;
            // Measure outside the projected bar silhouette: a world-plane point can be
            // hidden by the taller bar at this camera angle, even when the rim is visible.
            const center = i.screenAt(m.position.x, m.position.y, m.position.z);
            const tip = i.screenAt(m.position.x + along.x * span, m.position.y, m.position.z + along.z * span);
            const length = Math.hypot(tip.x - center.x, tip.y - center.y);
            const normal = { x: -(tip.y - center.y) / length, y: (tip.x - center.x) / length };
            const terrainSide = i.screenAt(m.position.x + across.x * sign, m.position.y, m.position.z + across.z * sign);
            if ((terrainSide.x - center.x) * normal.x + (terrainSide.y - center.y) * normal.y < 0) { normal.x *= -1; normal.y *= -1; }
            // The dark rim is wider than the bar and scales with the board, so at Duo sizes it is thicker than 4 px:
            // ground is read beyond the rim's own projected outline, and never nearer than the original 4 px.
            const rimBox = instances.find(r => Math.hypot(r.x - m.position.x, r.z - m.position.z) < 1e-4);
            let rimGap = 0;
            const boundary = [-0.18, -0.09, 0, 0.09, 0.18].map(t => {
              const core = i.screenAt(m.position.x + along.x * t * span, m.position.y, m.position.z + along.z * t * span);
              const reach = (half, low, high) => Math.max(...[-1, 1].flatMap(side => [low, high].map(top => i.screenAt(m.position.x + along.x * t * span + across.x * side * half, m.position.y + top, m.position.z + along.z * t * span + across.z * side * half))).map(p => (p.x - core.x) * normal.x + (p.y - core.y) * normal.y));
              const extent = reach(0.08, -0.035, 0.035);
              if (rimBox) rimGap = Math.max(rimGap, reach(rimBox.width / 2, rimBox.y - m.position.y - rimBox.height / 2, rimBox.y - m.position.y + rimBox.height / 2) - extent);
              return { x: core.x + normal.x * extent, y: core.y + normal.y * extent };
            });
            const points = distance => boundary.map(p => ({ x: p.x + normal.x * distance, y: p.y + normal.y * distance }));
            samples.push({ edge: edge.id, terrain: h.terrain, rim: points(1), ground: points(Math.max(4, rimGap + 2)) });
          }
          return { id: edge.id, x: m.position.x, y: m.position.y, z: m.position.z, width: m.geometry.parameters.width, height: m.geometry.parameters.height, length: m.geometry.parameters.depth, span, color: m.material.color.getHexString(), emissive: m.material.emissive.getHexString() };
        });
        return { seed: s.seed, current: s.current, color: s.players.find(p => p.id === s.current).color, view: i.view, wasCalm: i.wasCalm, legal: g.getState().highlights().edges,
          proxies: i.pickables.filter(o => o.userData.kind === "edge").map(o => o.userData.id), bars: described, samples, instances,
          rim: rim ? { count: rim.count, color: rim.material.color.getHexString(), pickable: i.pickables.includes(rim), instanced: Boolean(rim.isInstancedMesh), geometries: i.marks.children.filter(m => m.userData.kind === "edge-outlines").length } : null };
      }, f);
      check(`${tag}: real setup actions show all legal path bars`, info.seed === 590 && info.current === lead && info.bars.length > 0 && info.bars.length === info.legal.length);
      check(`${tag}: overhead and requested motion preference`, info.view === "overhead" && info.wasCalm === reduce);
      check(`${tag}: original edge pick targets`, JSON.stringify([...info.proxies].sort()) === JSON.stringify([...info.legal].sort()));
      check(`${tag}: original bar dimensions and seat fill`, info.bars.every(b => b.width === 0.16 && b.height === 0.07 && Math.abs(b.length - b.span * 0.72) < 1e-8 && `#${b.color}` === info.color));
      check(`${tag}: one dark, non-pickable outline group covers every legal path, for every seat`, info.rim?.count === info.legal.length && info.rim.geometries === 1 && !info.rim.pickable && `#${info.rim.color}` === (pale ? RIM.dark : "#1c120a"), info.rim);
      if (pale) {
        check(`${tag}: one dark non-pickable instanced group`, info.rim?.geometries === 1 && info.rim.instanced && !info.rim.pickable && `#${info.rim.color}` === RIM.dark);
        check(`${tag}: every bar has a wider, longer rim below its top`, info.bars.every(b => {
          const r = info.instances.find(r => Math.hypot(r.x - b.x, r.z - b.z) < 1e-4);
          return r && r.width > b.width && r.length > b.length && r.y + r.height / 2 < b.y + b.height / 2 && r.y - r.height / 2 >= b.y - b.height / 2 - 1e-4;
        }));
        check(`${tag}: real grain and waste boundaries covered`, ["grain", "waste"].every(t => info.samples.some(s => s.terrain === t)));
      }
      const filename = `${tag}.png`;
      await page.screenshot({ path: join(OUT, filename) });
      // Each sample's pixels come from a capture clipped round its points: a whole-viewport capture can leave out the board canvas (#2059).
      const sampled = [];
      for (const sample of info.samples) {
        const points = [...sample.rim, ...sample.ground];
        const { clip, view } = await page.evaluate(points => {
          const x0 = Math.max(0, Math.floor(Math.min(...points.map(p => p.x))) - 1), y0 = Math.max(0, Math.floor(Math.min(...points.map(p => p.y))) - 1);
          const x1 = Math.min(innerWidth, Math.ceil(Math.max(...points.map(p => p.x))) + 2), y1 = Math.min(innerHeight, Math.ceil(Math.max(...points.map(p => p.y))) + 2);
          if (x1 <= x0 || y1 <= y0) throw new Error("contrast sample outside screenshot");
          return { clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, view: { w: innerWidth, h: innerHeight } };
        }, points);
        const image = await page.screenshot({ clip });
        // The reader below scales a viewport point by image size over viewport size, so each point goes in as its place in
        // the clip on that scale, and the sample keeps its own points.
        const inClip = p => ({ x: (p.x - clip.x) * view.w / clip.width, y: (p.y - clip.y) * view.h / clip.height });
        const samples = [{ ...sample, rim: sample.rim.map(inClip), ground: sample.ground.map(inClip) }];
        const [got] = await page.evaluate(async ({ base64, samples }) => {
          const image = new Image();
          await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; image.src = `data:image/png;base64,${base64}`; });
          const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
          const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0);
          const read = p => { const x = Math.round(p.x * image.width / innerWidth), y = Math.round(p.y * image.height / innerHeight); if (x < 0 || y < 0 || x >= image.width || y >= image.height) throw new Error("contrast sample outside screenshot"); return [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3); };
          return samples.map(s => ({ ...s, rimRGB: s.rim.map(read), groundRGB: s.ground.map(read) }));
        }, { base64: image.toString("base64"), samples });
        sampled.push({ ...sample, rimRGB: got.rimRGB, groundRGB: got.groundRGB });
      }
      const contrasts = sampled.map(s => { const a = median(s.rimRGB.map(luminance)), b = median(s.groundRGB.map(luminance)); return { ...s, contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }; });
      if (pale) for (const sample of contrasts) check(`${tag}: ${sample.terrain} edge ${sample.edge} contrast >= 3`, sample.contrast >= 3, { contrast: sample.contrast, rimRGB: sample.rimRGB, groundRGB: sample.groundRGB });
      const edgeId = info.bars[0].id, point = await page.evaluate(id => window.__isle.screenOf(id), edgeId);
      assert.ok(point);
      if (insets) check(`${tag}: chosen path is inside the safe area`, inside(point, insets, width, height), { point });
      await page.touchscreen.tap(point.x, point.y);
      await page.waitForFunction(id => window.__emberisle.getState().pendingPlace?.kind === "edge" && window.__emberisle.getState().pendingPlace?.id === id, edgeId, { timeout: STEP_MS });
      check(`${tag}: touch selects the intended path before confirmation`, true);
      // #3227: the tapped bar fills with the seat's colour and the rest stay white; a tapped ivory bar's outline also grows.
      const tapped = await page.evaluate((id) => {
        const i = window.__isle, bars = i.marks.children.filter((m) => m.userData.kind === "edge" && m.visible), rim = i.marks.children.find((m) => m.userData.kind === "edge-outlines");
        const matrix = new i.camera.matrixWorld.constructor();
        return bars.map((m, n) => { rim.getMatrixAt(n, matrix); const e = matrix.elements; return { picked: m.userData.id === id, fill: `#${m.material.emissive.getHexString()}`, grown: Math.hypot(e[0], e[1], e[2]) > 1.2 }; });
      }, edgeId);
      check(`${tag}: only the tapped path fills with the seat colour`, tapped.filter((b) => b.picked).length === 1 && tapped.every((b) => b.fill === (b.picked ? info.color : "#ffffff") && b.grown === (pale && b.picked)), tapped.filter((b) => b.picked));
      if (insets) {
        const chip = await page.getByTestId("place-chip").boundingBox();
        check(`${tag}: place chip is inside the safe area`, chip && chip.x >= insets.left && chip.y >= insets.top && chip.x + chip.width <= width - insets.right && chip.y + chip.height <= height - insets.bottom, chip);
      }
      await page.getByTestId("place-chip").tap();
      await page.waitForFunction(({ id, lead }) => window.__emberisle.getState().state.edges.find(e => e.id === id)?.path === lead, { id: edgeId, lead }, { timeout: STEP_MS });
      check(`${tag}: a real touch still places that path`, true);
      records.push({ ...test, filename, info, contrasts });
    } catch (error) {
      try {
        const page = ctx.pages()[0];
        if (page) {
          const state = await page.evaluate(() => { const g = window.__emberisle?.getState(), i = window.__isle; return { phase: g?.state?.phase, current: g?.state?.current, seq: g?.state?.seq, pendingPlace: g?.pendingPlace, screen: g?.screen, mode: g?.mode, lastSeq: i?.lastSeq, renders: i?.renders, painted: i?.__edgePaint }; });
          writeFileSync(join(OUT, `${tag}-failure.json`), JSON.stringify(state, null, 2));
          await page.screenshot({ path: join(OUT, `${tag}-failure.png`) });
          console.error("legal-edge failure state", JSON.stringify(state));
        }
      } catch (captureError) { console.error("legal-edge diagnostic failed", String(captureError)); }
      throw error;
    } finally { await ctx.close(); await browser.close(); browser = undefined; }
  }
  await everyLand(vite, fixtures.p0.state);
  check("zero console errors", errors.length === 0, errors);
  writeFileSync(join(OUT, "measurements.json"), JSON.stringify({ seed: 590, node: process.version, browser: browserVersion, sourceSHA256: createHash("sha256").update(readFileSync("src/lib/scene/isle-renderer.ts")).digest("hex"), sampling: "median linear-sRGB luminance of five fixed pixels 1 CSS pixel outside the projected bar silhouette and ground pixels 4 CSS pixels outside; WCAG ratio", records, failures: fails, errors }, null, 2));
  if (fails.length) { console.error(`legal-edge-prove: ${fails.length} failed checks`); process.exitCode = 1; }
  else console.log(`legal-edge-prove: ok (${cases.length} real-game cases)`);
} catch (error) { console.error(error); process.exitCode = 1; }
finally { await browser?.close(); await vite.close(); }
