// #722 (#608): the decorative board cue under a bot's line (src/lib/scene/bot-cues.ts, docs/design/bot-action-moments.md,
// "Decorative targets"). Part 1 drives the cue layer alone with a stub board: epochs, preemption, expiry, missing and
// replaced targets, rebuilds and disposal. Part 2 runs the real renderer in the real game at 1280x720 and 390x844, with
// motion and with reduced motion, and (#2590) at the Duo sizes with safe-area insets (`--sizes`): each target kind, both edges of a Path fortune, legal marks, pick hits and camera matrices
// unchanged, the cue visible on screen, a steady outline under reduced motion, a rebuild, a new island, expiry with no
// input, and no leaked geometry. #723: the cue's strongest part stands 3:1 from every ground for every seat, and the accent
// shows the seat's own colour (the accepted standard, docs/design/bot-action-moments.md, "Decorative targets").
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8173;
const OUT = process.env.PROOF_ARTIFACT_DIR || "test-results/bot-cues";
const fails = [];
const errors = [];
let checks = 0;
const check = (name, ok, data) => {
  checks++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) fails.push(name);
};

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
let browser;
try {
  await vite.listen();
  const THREE = await vite.ssrLoadModule("three");
  const { BotCues, BANDS, CUE, LIFT, RIM_W } = await vite.ssrLoadModule("/src/lib/scene/bot-cues.ts");
  const { RIM } = await vite.ssrLoadModule("/src/lib/scene/palette.ts");
  const { PLAYER_COLORS } = await vite.ssrLoadModule("/src/lib/game/types.ts");
  const { EXPANDED_COLORS } = await vite.ssrLoadModule("/src/lib/game/expanded.ts");
  // WCAG 2 contrast from #rrggbb, computed here, independent of three.js.
  const lumHex = (hex) => { const n = parseInt(hex.slice(1), 16); const l = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * l(n >> 16) + 0.7152 * l((n >> 8) & 255) + 0.0722 * l(n & 255); };
  const contrast = (a, b) => { const x = lumHex(a), y = lumHex(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const SEATS = [...new Set([...PLAYER_COLORS, ...EXPANDED_COLORS])];
  // #723: what a solid unlit colour shows as on screen. The frame goes through the composer's OutputPass, which applies
  // three's ACESFilmicToneMapping (tonemapping_pars_fragment) at the renderer's exposure, then sRGB. Linear in, #rrggbb out.
  const linOf = (hex) => [1, 3, 5].map((k) => { const v = parseInt(hex.slice(k, k + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  const aces = (rgb, exposure) => {
    const mul = (m, v) => m.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]);
    const fit = (v) => (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.432951) + 0.238081);
    const into = [[0.59719, 0.35458, 0.04823], [0.076, 0.90834, 0.01566], [0.0284, 0.13383, 0.83777]];
    const out = [[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]];
    const enc = (v) => Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
    return "#" + mul(out, mul(into, rgb.map((v) => (v * exposure) / 0.6)).map(fit)).map((v) => enc(Math.min(1, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
  };
  // Light rim at opacity `o` over the dark outline, blended in the linear frame before the tone map.
  const rimAt = (o) => linOf(RIM.light).map((v, k) => o * v + (1 - o) * linOf(RIM.dark)[k]);

  // ---- Part 1: the layer alone ----
  {
    const board = new Map([
      ["v1", { kind: "vertex", x: 1, y: 0.3, z: 2 }],
      ["a|b", { kind: "edge", x: 0.5, y: 0.3, z: -1, rot: 0.5, span: 1 }],
      ["b|c", { kind: "edge", x: 1.5, y: 0.3, z: -1, rot: 1.5, span: 1 }],
      ["0,0", { kind: "hex", x: 0, y: 0.3, z: 0 }],
    ]);
    const resolve = (id) => board.get(id) ?? null;
    const disposed = { geo: 0, mat: 0 };
    const created = { geo: new Set(), mat: new Set() };
    const track = (cues) => cues.group.traverse((o) => {
      if (o.geometry && !created.geo.has(o.geometry)) { created.geo.add(o.geometry); o.geometry.addEventListener("dispose", () => disposed.geo++); }
      if (o.material && !created.mat.has(o.material)) { created.mat.add(o.material); o.material.addEventListener("dispose", () => disposed.mat++); }
    });
    const cues = new BotCues();
    const kids = () => cues.group.children;
    const up = () => kids().length > 0;
    // Which board ids the cue covers now, read back from its meshes' places.
    const covered = () => [...board.entries()].filter(([, t]) => kids().some((m) => Math.abs(m.position.x - t.x) < 1e-9 && Math.abs(m.position.z - t.z) < 1e-9 && Math.abs(m.position.y - t.y - LIFT) < 0.01)).map(([id]) => id);
    const req = (epoch, targets, until = 2000, color = PLAYER_COLORS[1]) => ({ epoch, targets, color, until });

    check("layer: a corner, both Path-fortune edges and a hex each draw", cues.show(req(1, ["v1"]), resolve) === 1 && cues.show(req(1, ["a|b", "b|c"]), resolve) === 2 && cues.show(req(1, ["0,0"]), resolve) === 1);
    check("layer: each target is a dark outline, a light rim and an accent, each above the last", kids().length === 3 && kids().every((m, k) => k === 0 || (m.position.y > kids()[k - 1].position.y && m.renderOrder > kids()[k - 1].renderOrder)));
    const hexGeo = kids().map((m) => m.geometry.parameters);
    check("layer: the hex rim is a 6-sided band, the neutral edge wider on both sides", hexGeo.every((g) => g.thetaSegments === 6) && Math.abs(hexGeo[0].outerRadius - hexGeo[1].outerRadius - RIM_W) < 1e-12 && Math.abs(hexGeo[1].innerRadius - hexGeo[0].innerRadius - RIM_W) < 1e-12, hexGeo);
    check("layer: a hex is turned so its corners sit on the board's", kids().every((m) => Math.abs(m.rotation.z - Math.PI / 6) < 1e-12 && Math.abs(m.rotation.x + Math.PI / 2) < 1e-12));
    cues.show(req(1, ["a|b", "b|c"]), resolve);
    track(cues);
    const plates = kids().map((m) => ({ ...m.geometry.parameters, rot: m.rotation.z }));
    check("layer: both edges drawn, each a plate turned to its own edge", JSON.stringify(covered()) === '["a|b","b|c"]' && plates.map((p) => p.rot).join() === "0.5,0.5,0.5,1.5,1.5,1.5" && Math.abs(plates[0].width - plates[1].width - 2 * RIM_W) < 1e-12 && Math.abs(plates[1].width - plates[2].width - 2 * RIM_W) < 1e-12 && Math.abs(plates[2].height - 2 * CUE.edge[1]) < 1e-12, plates);
    cues.show(req(1, ["v1"]), resolve);
    const ring = kids().map((m) => m.geometry.parameters);
    check("layer: a corner ring lies outside a built piece's base (0.28) and the home halo's band (0.39)", ring[1].innerRadius > 0.39 && ring[0].innerRadius > 0.28 && ring[1].thetaSegments === 40, ring);
    check("layer: a missing id is skipped, not swapped for another", cues.show(req(1, ["gone", "v1"]), resolve) === 1 && JSON.stringify(covered()) === '["v1"]');
    check("layer: nothing to draw means no cue at all", cues.show(req(1, ["gone"]), resolve) === 0 && !up());
    check("layer: no colour draws nothing", cues.show(req(1, ["v1"], 2000, null), resolve) === 0 && !up());
    cues.show(req(1, ["v1"], 0), resolve);
    check("layer: a line already past its deadline ends on the next step", cues.step(1, true) === true && !up());

    // Pulse and reduced motion.
    cues.show(req(2, ["v1"], 5000), resolve);
    const accent = () => kids()[1].material;
    const edge = () => kids()[0].material;
    const ops = [0, 200, 450, 700].map((t) => (cues.step(t, false), accent().opacity));
    check("layer: with motion the light rim pulses between 0.7 and 1", new Set(ops.map((o) => o.toFixed(3))).size > 2 && ops.every((o) => o >= 0.7 - 1e-9 && o <= 1 + 1e-9), ops);
    check("layer: the accent stays solid, so it shows the seat's own colour", kids()[2].material.opacity === 1);
    const calm = [800, 1100, 1400].map((t) => (cues.step(t, true), accent().opacity));
    check("layer: reduced motion holds a steady full outline", calm.every((o) => o === 1), calm);
    check("layer: reduced motion asks for no frame while nothing changes", cues.step(1600, true) === false);
    check("layer: the neutral edge stays opaque and does not pulse", edge().opacity === 1);
    check("layer: unlit, untone-mapped, depth-tested, writes no depth, casts no shadow", [accent(), edge()].every((m) => m.isMeshBasicMaterial && !m.toneMapped && m.depthTest && !m.depthWrite) && kids().every((m) => !m.castShadow && !m.receiveShadow));

    // Expiry.
    check("layer: still up just before its end", cues.step(4999, true) === false && up());
    check("layer: gone at its end, and the step reports the change", cues.step(5000, true) === true && !up());
    check("layer: nothing up, no frame asked for", cues.step(5100, false) === false);

    // Preemption and epochs.
    cues.show(req(3, ["v1"]), resolve);
    cues.show(req(3, ["0,0"]), resolve);
    check("layer: a new line replaces the cue that was up", JSON.stringify(covered()) === '["0,0"]' && kids().length === 3);
    check("layer: an older epoch's line is refused and leaves the cue", cues.show(req(2, ["v1"]), resolve) === 0 && JSON.stringify(covered()) === '["0,0"]');
    check("layer: a line with no targets ends the cue", cues.show(req(3, []), resolve) === 0 && !up());
    cues.show(req(4, []), resolve);
    check("layer: a newer epoch with no targets refuses older lines from then on", cues.show(req(3, ["v1"]), resolve) === 0 && !up() && cues.show(req(4, ["v1"]), resolve) === 1);
    check("layer: a NaN epoch is refused", cues.show(req(NaN, ["0,0"]), resolve) === 0 && JSON.stringify(covered()) === '["v1"]');

    // Rebuilds: the same ids on the board as it is now.
    cues.show(req(4, ["v1", "a|b"]), resolve);
    track(cues);
    board.set("v1", { kind: "vertex", x: 1, y: 0.5, z: 2 });
    cues.resync(resolve);
    track(cues);
    check("layer: a rebuild places the same ids again at their new spots", JSON.stringify(covered()) === '["v1","a|b"]' && Math.abs(kids()[0].position.y - (0.5 + LIFT)) < 1e-12);
    board.delete("a|b");
    cues.resync(resolve);
    check("layer: a target gone after a rebuild drops out", JSON.stringify(covered()) === '["v1"]');
    board.delete("v1");
    cues.resync(resolve);
    check("layer: when every target is gone the cue ends", !up() && cues.step(0, false) === false);
    board.set("v1", { kind: "vertex", x: 0, y: 0, z: 0 });
    cues.resync(resolve);
    check("layer: an ended cue never comes back on a rebuild", !up());

    // Cleanup.
    cues.show(req(4, ["v1", "0,0", "b|c"]), resolve);
    track(cues);
    cues.dispose();
    check("layer: dispose releases every geometry and material it made", disposed.geo === created.geo.size && disposed.mat === created.mat.size && created.mat.size === 3, { disposed, made: { geo: created.geo.size, mat: created.mat.size } });

    // Both rims for every seat colour, four-seat and expanded, as the pieces have: the dark outline outside the light rim.
    const banded = SEATS.map((c) => { const k = new BotCues(); k.show(req(9, ["v1"], 2000, c), resolve); const out = k.group.children.map((m) => `#${m.material.color.getHexString()}`); k.dispose(); return out; });
    check("layer: every seat gets the dark outline, then the light rim, then its own colour", banded.every((b, i) => b.join() === [RIM.dark, RIM.light, SEATS[i]].join() && BANDS.join() === [RIM.dark, RIM.light].join()), banded);
  }

  // ---- Part 2: the real renderer ----
  const { createGame } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  // Real roll-off to p0's setup turn (legal corners up), then Tide (p1) and Dune (p2) are given pieces as a bot would have.
  const fixture = () => {
    let state = createGame({ seed: 722, humans: ["Ember", "Tide", "Dune", "Pine"].map((name) => ({ name })), bots: 0 });
    const descriptor = Object.getOwnPropertyDescriptor(crypto, "getRandomValues");
    let die = 1;
    try {
      Object.defineProperty(crypto, "getRandomValues", { configurable: true, value: (b) => { b.fill(die - 1); return b; } });
      for (let n = 0; state.phase === "rollOff" && n < 12; n++) {
        die = state.current === "p0" ? 6 : 1 + Number(state.current.slice(1));
        const next = applyAction(state, state.current, { type: "roll" });
        assert.equal(next.error, undefined);
        state = next.state;
      }
    } finally {
      if (descriptor) Object.defineProperty(crypto, "getRandomValues", descriptor);
      else delete crypto.getRandomValues;
    }
    assert.equal(state.phase, "setupSettle");
    assert.equal(state.current, "p0");
    state = structuredClone(state);
    const land = new Map(state.hexes.map((h) => [h.id, h.terrain]));
    const inland = (v) => v.hexes.length === 3 && v.hexes.every((id) => land.get(id) && land.get(id) !== "sea");
    const byDist = (a, b) => a.x * a.x + a.z * a.z - (b.x * b.x + b.z * b.z);
    const corners = state.vertices.filter(inland).sort(byDist);
    const tide = corners[0];
    const near = new Set(state.edges.filter((e) => e.va === tide.id || e.vb === tide.id).flatMap((e) => [e.va, e.vb]));
    const dune = corners.find((v) => !near.has(v.id) && Math.hypot(v.x - tide.x, v.z - tide.z) > 2.5);
    const set = (v, playerId) => { state.vertices.find((x) => x.id === v.id).building = { playerId, kind: "outpost" }; };
    set(tide, "p1");
    set(dune, "p2");
    const tideEdges = state.edges.filter((e) => e.va === tide.id || e.vb === tide.id).slice(0, 2);
    for (const e of tideEdges) e.path = "p1";
    const duneEdge = state.edges.find((e) => e.va === dune.id || e.vb === dune.id);
    duneEdge.path = "p2";
    // The wayfarer's hex: a pale one (grain or waste) away from both, for the hardest ground.
    const hex = state.hexes.filter((h) => ["grain", "waste"].includes(h.terrain) && !tide.hexes.includes(h.id) && !dune.hexes.includes(h.id))[0];
    state.robberHex = hex.id;
    state.seq += 1;
    return { state, tide: tide.id, dune: dune.id, tideEdges: tideEdges.map((e) => e.id), duneEdge: duneEdge.id, hex: hex.id };
  };
  const f = fixture();
  const other = createGame({ seed: 7220, humans: ["Ember", "Tide", "Dune", "Pine"].map((name) => ({ name })), bots: 0 });
  mkdirSync(OUT, { recursive: true });

  // #2590: two sets, so CI runs them on two legs. `--sizes base` or `--sizes phones`; no flag runs both.
  const SETS = {
    base: [
      { width: 1280, height: 720, mobile: false, reduce: false },
      { width: 1280, height: 720, mobile: false, reduce: true },
      { width: 390, height: 844, mobile: true, reduce: false },
      { width: 390, height: 844, mobile: true, reduce: true },
    ],
    // The Duo inside and outside, both ways up, with their safe-area insets, as hud-safe-area-prove treats them, and the
    // two small phones (568x320 and 320x568, no notch). Motion at each; reduced motion too on a sideways Duo and 568x320.
    phones: [
      { width: 890, height: 626, mobile: true, reduce: false, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
      { width: 890, height: 626, mobile: true, reduce: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
      { width: 626, height: 890, mobile: true, reduce: false, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
      { width: 678, height: 466, mobile: true, reduce: false, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
      { width: 466, height: 678, mobile: true, reduce: false, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
      { width: 568, height: 320, mobile: true, reduce: false, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
      { width: 568, height: 320, mobile: true, reduce: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
      { width: 320, height: 568, mobile: true, reduce: false, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
    ],
  };
  const sizesAt = process.argv.indexOf("--sizes");
  const pick = sizesAt < 0 ? null : process.argv[sizesAt + 1];
  assert.ok(pick === null || SETS[pick], `--sizes takes ${Object.keys(SETS).join(" or ")}`);
  const cases = pick ? SETS[pick] : [...SETS.base, ...SETS.phones];
  console.log(`bot-cues-prove: part 2 sizes ${cases.map((c) => `${c.width}x${c.height}-${c.reduce ? "reduce" : "motion"}`).join(", ")}`);
  const records = [];
  for (const test of cases) {
    const tag = `${test.width}x${test.height}-${test.reduce ? "reduce" : "motion"}`;
    browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    const ctx = await browser.newContext({ viewport: { width: test.width, height: test.height }, deviceScaleFactor: 1, isMobile: test.mobile, hasTouch: test.mobile, reducedMotion: test.reduce ? "reduce" : "no-preference" });
    try {
      await ctx.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
      const page = await ctx.newPage();
      if (test.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: test.insets });
      page.on("console", (m) => { if (m.type() === "error") errors.push(`${tag}: ${m.text()}`); });
      page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle, null, { timeout: STEP_MS });
      await page.evaluate((state) => {
        const g = window.__emberisle, start = g.getState().startHotseat;
        g.setState({ seatCount: 4, startHotseat: (count) => { start(count); g.setState({ state, localId: state.current, banner: null, error: null }); } });
      }, f.state);
      await page.getByRole("button", { name: "Pass and play", exact: true }).click();
      // Which of `cands` the cue covers now, read back from its meshes' places on the board.
      await page.evaluate((LIFT) => {
        window.__cueIds = (cands) => { const i = window.__isle, kids = i.cues.group.children; return cands.filter((id) => { const t = i.cueAt(id); return t && kids.some((m) => Math.abs(m.position.x - t.x) < 1e-9 && Math.abs(m.position.z - t.z) < 1e-9 && Math.abs(m.position.y - t.y - LIFT) < 0.01); }); };
      }, LIFT);
      const settled = (seq = f.state.seq) => page.waitForFunction((seq) => {
        const i = window.__isle;
        return i?.lastSeq === seq && i.landReady && !i.refitDue && !i.glide && i.landings.length === 0 && !i.dust.active && !i.jelly?.busy();
      }, seq, { timeout: STEP_MS });
      await settled();
      await page.waitForFunction(() => !document.querySelector('[data-testid="banner"]'), null, { timeout: STEP_MS });
      // Two draws with nothing new, so the baseline frame is the settled one.
      const drawn = async () => { const r = await page.evaluate(() => window.__isle.renders); await page.evaluate(() => window.__isle.wake()); await page.waitForFunction((r) => window.__isle.renders >= r + 2, r, { timeout: STEP_MS }); };
      await drawn();

      // What the board looks like to the game before any cue: marks, picks, legal ids, camera, pieces.
      const snapshot = (ids) => page.evaluate((ids) => {
        const i = window.__isle, cam = i.cam();
        cam.updateMatrixWorld();
        const hits = {};
        for (const id of ids) {
          const p = i.screenOf(id);
          hits[id] = i.hitsAt({ clientX: p.x, clientY: p.y }, true).map((h) => `${h.kind}:${h.id}`);
          // Points round the target, where the cue's rim lies, too.
          for (const [dx, dy] of [[12, 0], [-12, 0], [0, 12], [0, -12]]) hits[`${id}@${dx},${dy}`] = i.hitsAt({ clientX: p.x + dx, clientY: p.y + dy }, true).map((h) => `${h.kind}:${h.id}`);
        }
        return {
          legal: [...i.legalIds].sort(),
          picks: i.pickables.map((o) => `${o.userData.kind}:${o.userData.id}`).sort(),
          marks: i.marks.children.map((m) => `${m.userData.kind}:${m.userData.id ?? ""}:${m.position.toArray().map((n) => n.toFixed(5))}`).sort(),
          camera: [...cam.projectionMatrix.elements, ...cam.matrixWorld.elements].map((n) => +n.toFixed(9)),
          pieces: i.pieces.children.map((o) => `${o.position.toArray().map((n) => n.toFixed(5))}|${o.scale.toArray().map((n) => n.toFixed(5))}`).sort(),
          inScene: i.scene.children.includes(i.cues.group),
          pickableCue: i.pickables.some((o) => { let x = o; while (x) { if (x === i.cues.group) return true; x = x.parent; } return false; }),
          inMarks: i.marks.children.includes(i.cues.group),
          geometries: i.renderer.info.memory.geometries,
          view: i.view,
          calm: i.wasCalm,
        };
      }, ids);
      const targets = [f.tide, ...f.tideEdges, f.hex, f.dune, f.duneEdge];
      const base = await snapshot(targets);
      check(`${tag}: legal corners are up for the seat to act`, base.legal.length > 0 && base.calm === test.reduce, { legal: base.legal.length, view: base.view });
      await page.screenshot({ path: join(OUT, `${tag}-0-before.png`) });

      // Each target's footprint on screen: the box round its cue's outer edge, for the pixel checks.
      const footprints = (spec) => page.evaluate(({ spec, CUE, RIM_W, LIFT }) => {
        const i = window.__isle, out = [];
        for (const id of spec) {
          const t = i.cueAt(id);
          if (!t) continue;
          const y = t.y + LIFT, pts = [];
          if (t.kind === "edge") {
            const along = { x: Math.sin(t.rot), z: Math.cos(t.rot) }, across = { x: along.z, z: -along.x };
            const w = CUE.edge[0] + RIM_W, l = CUE.edge[1] * t.span + RIM_W;
            for (const u of [-1, 1]) for (const v of [-1, 1]) pts.push(i.screenAt(t.x + along.x * u * l + across.x * v * w, y, t.z + along.z * u * l + across.z * v * w));
          } else {
            const r = CUE[t.kind][0] + RIM_W;
            for (let k = 0; k < 24; k++) { const a = (k / 24) * Math.PI * 2; pts.push(i.screenAt(t.x + Math.cos(a) * r, y, t.z + Math.sin(a) * r)); }
          }
          const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
          out.push({ id, kind: t.kind, box: { x0: Math.floor(Math.min(...xs)), y0: Math.floor(Math.min(...ys)), x1: Math.ceil(Math.max(...xs)), y1: Math.ceil(Math.max(...ys)) } });
        }
        return out;
      }, { spec, CUE, RIM_W, LIFT });
      // The pixel checks read captures clipped to each footprint, never the whole viewport: a whole-viewport capture can
      // leave out the board canvas (#2059). Before any cue: each target's footprint and the pixels in it.
      const clipOf = (box) => page.evaluate((box) => {
        const x0 = Math.max(0, box.x0), y0 = Math.max(0, box.y0);
        return { x: x0, y: y0, width: Math.max(1, Math.min(innerWidth, box.x1) - x0), height: Math.max(1, Math.min(innerHeight, box.y1) - y0) };
      }, box);
      const baseShots = new Map();
      for (const fp of await footprints(targets)) {
        const clip = await clipOf(fp.box);
        baseShots.set(fp.id, { clip, png: await page.screenshot({ clip }) });
      }
      // #723: the ground the cue lies on, before any cue: a 7x7 patch on each terrain off its token, the wayfarer's (dulled)
      // hex, and the water past the coast. Each is the patch's median colour.
      const patch = async (p) => {
        const png = await page.screenshot({ clip: { x: Math.round(p.x) - 3, y: Math.round(p.y) - 3, width: 7, height: 7 } });
        return page.evaluate(async (b64) => {
          const img = new Image();
          await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = `data:image/png;base64,${b64}`; });
          const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
          const x = c.getContext("2d"); x.drawImage(img, 0, 0);
          const d = x.getImageData(0, 0, img.width, img.height).data, ch = [[], [], []];
          for (let k = 0; k < d.length; k += 4) for (let j = 0; j < 3; j++) ch[j].push(d[k + j]);
          return "#" + ch.map((v) => v.sort((a, b) => a - b)[v.length >> 1].toString(16).padStart(2, "0")).join("");
        }, png.toString("base64"));
      };
      const groundSpots = await page.evaluate(({ hex }) => {
        const i = window.__isle, st = window.__emberisle.getState().state, out = {};
        // Water: past the outermost hex whose far side is on screen.
        const seaAt = (t) => { const d = Math.hypot(t.x, t.z), k = (d + 1.6) / d; return i.screenAt(t.x * k, 0, t.z * k); };
        const far = st.hexes.map((h) => ({ h, t: i.cueAt(h.id) })).sort((a, b) => Math.hypot(b.t.x, b.t.z) - Math.hypot(a.t.x, a.t.z))
          .find(({ t }) => { const p = seaAt(t); return p.x > 8 && p.y > 8 && p.x < innerWidth - 8 && p.y < innerHeight - 8; });
        for (const h of st.hexes) {
          const key = h.id === hex ? "wayfarer hex" : h.terrain;
          if (out[key]) continue;
          const t = i.cueAt(h.id);
          // Toward the camera from the centre, clear of the number token and of any piece on the far corners.
          out[key] = i.screenAt(t.x, t.y, t.z + 0.55);
        }
        out.water = seaAt(far.t);
        return { spots: out, exposure: i.renderer.toneMappingExposure };
      }, { hex: f.hex });
      const grounds = {};
      for (const [k, p] of Object.entries(groundSpots.spots)) grounds[k] = await patch(p);
      const exposure = groundSpots.exposure;
      // The cue's strongest part against each ground, for every seat: the dark outline, the light rim at its faintest
      // (0.7 with motion, 1 with reduced motion) and the solid accent, as they show after the tone map. Accepted standard
      // (Fable look check 7660826942, under the 2026-11-28 delegation): at least 3:1 on every terrain, on water, every seat.
      const shown = { dark: aces(linOf(RIM.dark), exposure), light: aces(rimAt(test.reduce ? 1 : 0.7), exposure) };
      const worst = [];
      for (const seat of SEATS) for (const [ground, g] of Object.entries(grounds)) {
        const parts = { ...shown, accent: aces(linOf(seat), exposure) };
        const best = Math.max(...Object.values(parts).map((c) => contrast(c, g)));
        worst.push({ seat, ground, g, best: +best.toFixed(2) });
      }
      worst.sort((a, b) => a.best - b.best);
      check(`${tag}: the cue's strongest part stands at least 3:1 from the ground on ${Object.keys(grounds).join(", ")}, for all ${SEATS.length} seats`, worst.length > 30 && worst[0].best >= 3 && Object.keys(grounds).length >= 8, { lowest: worst.slice(0, 3), shown, grounds });

      // Pixels that differ between two captures of the same box by 40 or more on some channel, and each one's WCAG contrast
      // against what was there before.
      const diffBox = (a, b) => page.evaluate(async ({ a, b }) => {
        const load = async (b64) => {
          const img = new Image();
          await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = `data:image/png;base64,${b64}`; });
          const c = document.createElement("canvas"); c.width = img.width; c.height = img.height;
          const x = c.getContext("2d"); x.drawImage(img, 0, 0);
          return x.getImageData(0, 0, img.width, img.height).data;
        };
        const p = await load(a), q = await load(b);
        const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const lum = (d, k) => 0.2126 * lin(d[k]) + 0.7152 * lin(d[k + 1]) + 0.0722 * lin(d[k + 2]);
        const ratios = [];
        for (let k = 0; k < p.length; k += 4) {
          if (Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2])) < 40) continue;
          const x = lum(p, k), y = lum(q, k);
          ratios.push((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05));
        }
        ratios.sort((x, y) => x - y);
        return { area: p.length / 4, changed: ratios.length, medianContrastVsBefore: +(ratios[Math.floor(ratios.length / 2)] ?? 1).toFixed(2) };
      }, { a: a.toString("base64"), b: b.toString("base64") });
      const lum = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((s, v, k) => s + v * [0.2126, 0.7152, 0.0722][k], 0);
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;

      const record = { ...test, kinds: {} };
      // One line per kind, as the presenter would send them: Tide's outpost, Tide's two Path-fortune edges, the wayfarer's
      // hex, then Dune's (ivory) outpost and path.
      const lines = [
        { name: "corner", actor: "p1", targets: [f.tide] },
        { name: "path fortune", actor: "p1", targets: f.tideEdges },
        { name: "wayfarer hex", actor: "p1", targets: [f.hex] },
        { name: "ivory corner and path", actor: "p2", targets: [f.dune, f.duneEdge] },
      ];
      let epoch = 1;
      for (const line of lines) {
        const n = await page.evaluate(({ line, epoch }) => window.__isle.cueTargets(epoch, line.actor, line.targets, performance.now() + 60_000), { line, epoch });
        check(`${tag}: ${line.name} draws every target`, n === line.targets.length, { n });
        await drawn();
        await page.screenshot({ path: join(OUT, `${tag}-${line.name.replace(/ /g, "-")}.png`) });
        const after = await snapshot(targets);
        check(`${tag}: ${line.name}: legal ids, pick volumes and marks unchanged`, JSON.stringify([after.legal, after.picks, after.marks]) === JSON.stringify([base.legal, base.picks, base.marks]));
        check(`${tag}: ${line.name}: pick hits at and round every target unchanged`, JSON.stringify(after.hits) === JSON.stringify(base.hits));
        check(`${tag}: ${line.name}: camera matrices unchanged`, JSON.stringify(after.camera) === JSON.stringify(base.camera));
        check(`${tag}: ${line.name}: pieces' places and scales unchanged`, JSON.stringify(after.pieces) === JSON.stringify(base.pieces));
        check(`${tag}: ${line.name}: own scene layer, outside marks and pickables`, after.inScene && !after.inMarks && !after.pickableCue);
        for (const fp of await footprints(line.targets)) {
          const before = baseShots.get(fp.id);
          const d = await diffBox(before.png, await page.screenshot({ clip: before.clip }));
          record.kinds[`${line.name}:${fp.kind}`] = d;
          // The piece covers the far half of a corner ring or path plate at the diorama's tilt, and tall ground (forest
          // hills) can hide more, so the bar is a visible patch: at least 40 changed pixels at these sizes.
          check(`${tag}: ${line.name}: the ${fp.kind} cue shows on screen`, d.changed >= 40, d);
        }
        const mat = await page.evaluate(() => window.__isle.cues.group.children.slice(0, 3).map((m) => `#${m.material.color.getHexString()}`));
        const seat = f.state.players.find((p) => p.id === line.actor).color;
        check(`${tag}: ${line.name}: dark outline, light rim, then the actor's colour`, mat.join() === [RIM.dark, RIM.light, seat].join(), mat);
        if (line.targets[0] === f.tide || line.targets[0] === f.dune) {
          // The accent shows the seat's own colour, not a tint: the corner ring's middle, where it is not behind the piece,
          // is within 12 per channel of the seat colour through the tone map.
          const spots = await page.evaluate(({ id, mid, LIFT }) => {
            const i = window.__isle, t = i.cueAt(id);
            return Array.from({ length: 16 }, (_, k) => i.screenAt(t.x + Math.cos((k * Math.PI) / 8) * mid, t.y + LIFT, t.z + Math.sin((k * Math.PI) / 8) * mid));
          }, { id: line.targets[0], mid: (CUE.vertex[0] + CUE.vertex[1]) / 2, LIFT });
          const want = aces(linOf(seat), exposure), rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
          const near = [];
          for (const p of spots) { const got = await patch({ x: p.x, y: p.y }); near.push({ got, off: Math.max(...rgb(got).map((v, k) => Math.abs(v - rgb(want)[k]))) }); }
          const hits = near.filter((n) => n.off <= 12);
          check(`${tag}: ${line.name}: the accent shows as the seat colour ${seat} (${want} through the tone map), not a pale tint`, hits.length >= 3, { want, samples: near.map((n) => n.got) });
          // #2899: on the two small phones the old narrow band (#2605) still gave up to 4 of 16, so they need 6.
          // Counted with the rim held still: at its faintest it leaves only 5 with today's band at 320x568.
          if (Math.min(test.width, test.height) === 320) {
            await page.emulateMedia({ reducedMotion: "reduce" });
            await drawn();
            let steady = 0;
            for (const p of spots) { const got = await patch({ x: p.x, y: p.y }); if (Math.max(...rgb(got).map((v, k) => Math.abs(v - rgb(want)[k]))) <= 12) steady++; }
            await page.emulateMedia({ reducedMotion: test.reduce ? "reduce" : "no-preference" });
            check(`${tag}: ${line.name}: at least 6 of 16 accent samples show the seat colour on a small phone`, steady >= 6, { hits: steady, of: spots.length });
          }
        }
      }

      // Pulse with motion; a steady outline with reduced motion.
      const ops = [];
      for (let k = 0; k < 4; k++) {
        await page.waitForTimeout(170);
        ops.push(await page.evaluate(() => window.__isle.cues.group.children[1]?.material.opacity));
      }
      if (test.reduce) check(`${tag}: reduced motion: the light rim holds still at full`, ops.every((o) => o === 1), ops);
      else check(`${tag}: motion: the light rim pulses`, new Set(ops.map((o) => o.toFixed(3))).size > 1, ops);

      // A rebuild: Dune builds a second path, so the board is pushed and the pieces rebuilt; the cue stays on the same ids.
      const geoBefore = await page.evaluate(() => {
        let n = 0;
        window.__isle.cues.group.traverse((o) => { if (o.geometry) { n++; o.geometry.addEventListener("dispose", () => (window.__cueFreed = (window.__cueFreed ?? 0) + 1)); } });
        return n;
      });
      const next = structuredClone(f.state);
      const extra = next.edges.find((e) => !e.path && (e.va === f.dune || e.vb === f.dune));
      extra.path = "p2";
      next.seq += 1;
      await page.evaluate((state) => window.__emberisle.setState({ state }), next);
      await page.waitForFunction((seq) => window.__isle.lastSeq === seq, next.seq, { timeout: STEP_MS });
      await drawn();
      const rebuilt = await page.evaluate((cands) => ({ ids: window.__cueIds(cands), meshes: window.__isle.cues.group.children.length, freed: window.__cueFreed ?? 0 }), targets);
      check(`${tag}: a rebuild keeps the same ids, placed on the new board`, JSON.stringify(rebuilt.ids) === JSON.stringify([f.dune, f.duneEdge]) && rebuilt.meshes === 6, rebuilt);
      check(`${tag}: a rebuild frees the old cue meshes`, rebuilt.freed >= geoBefore, { freed: rebuilt.freed, made: geoBefore });

      // Preemption and epochs on the real renderer.
      const pre = await page.evaluate(({ f, targets }) => {
        const i = window.__isle, until = performance.now() + 60_000;
        const n1 = i.cueTargets(2, "p1", [f.tide], until);
        const older = i.cueTargets(1, "p2", [f.dune], until);
        const kept = window.__cueIds(targets);
        const unknown = i.cueTargets(2, "p9", [f.tide], until);
        return { n1, older, kept, unknown, left: i.cues.group.children.length };
      }, { f, targets });
      check(`${tag}: an older epoch's line is refused and the cue stays`, pre.n1 === 1 && pre.older === 0 && JSON.stringify(pre.kept) === JSON.stringify([f.tide]));
      check(`${tag}: a line from a seat not on the board ends the cue and draws nothing`, pre.unknown === 0 && pre.left === 0);
      const reset = await page.evaluate(({ f, targets }) => {
        const i = window.__isle;
        i.cueTargets(3, "p1", [f.tide, "no-such-id"], performance.now() + 60_000);
        const partial = window.__cueIds([...targets, "no-such-id"]);
        const ended = i.cueTargets(4, "", [], 0);
        return { partial, ended, left: i.cues.group.children.length, refused: i.cueTargets(3, "p1", [f.tide], performance.now() + 60_000) };
      }, { f, targets });
      check(`${tag}: a missing id is skipped and the rest draw`, JSON.stringify(reset.partial) === JSON.stringify([f.tide]));
      check(`${tag}: a new epoch with no targets ends the cue and refuses older lines`, reset.ended === 0 && reset.left === 0 && reset.refused === 0);

      // A new island is a new deal: the cue ends, even on ids the new board shares with the old one.
      await page.evaluate(({ f }) => window.__isle.cueTargets(5, "p1", [f.tide, ...f.tideEdges], performance.now() + 60_000), { f });
      const island = structuredClone(other);
      island.seq = next.seq + 5;
      await page.evaluate((state) => window.__emberisle.setState({ state }), island);
      await page.waitForFunction((seq) => window.__isle.lastSeq === seq, island.seq, { timeout: STEP_MS });
      const gone = await page.evaluate(() => window.__isle.cues.group.children.length);
      const shared = [f.tide, ...f.tideEdges].filter((id) => island.vertices.some((v) => v.id === id) || island.edges.some((e) => e.id === id)).length;
      check(`${tag}: a new island ends the cue, even where its ids match the old board's`, gone === 0, { meshes: gone, shared });

      // Back to the fixture board; a short line ends by itself with no input, even when reduced motion runs no frames.
      await page.evaluate((state) => window.__emberisle.setState({ state }), { ...structuredClone(next), seq: island.seq + 1 });
      await settled(island.seq + 1);
      await drawn();
      const geo0 = await page.evaluate(() => window.__isle.renderer.info.memory.geometries);
      const end0 = await page.evaluate(({ f }) => { const until = performance.now() + 2500; window.__isle.cueTargets(6, "p1", [f.tide, ...f.tideEdges, f.hex], until); return until; }, { f });
      await drawn();
      const up = await page.evaluate(() => {
        const i = window.__isle;
        window.__cueEndFreed = 0;
        let made = 0;
        i.cues.group.traverse((o) => { if (o.geometry) { made++; o.geometry.addEventListener("dispose", () => window.__cueEndFreed++); } });
        return { meshes: i.cues.group.children.length, geo: i.renderer.info.memory.geometries, made };
      });
      // Past the deadline and the renderer's 1 s draw hold after it, with no input.
      await page.waitForFunction((t) => performance.now() > t + 1800, end0, { timeout: STEP_MS, polling: 100 });
      const r0 = await page.evaluate(() => window.__isle.renders);
      await page.waitForTimeout(300);
      const end = await page.evaluate(() => ({ meshes: window.__isle.cues.group.children.length, geo: window.__isle.renderer.info.memory.geometries, renders: window.__isle.renders, freed: window.__cueEndFreed }));
      check(`${tag}: a cue is up for its line`, up.meshes === 12 && up.geo > geo0, { up, geo0 });
      check(`${tag}: it ends by itself at its deadline`, end.meshes === 0, end);
      check(`${tag}: every cue geometry is freed when it ends`, end.freed === up.made, { made: up.made, freed: end.freed });
      check(`${tag}: no cue geometry left on the GPU after it ends`, end.geo === geo0, { geo0, up: up.geo, end: end.geo });
      if (test.reduce) check(`${tag}: reduced motion goes back to no frames once the cue is gone`, end.renders === r0, { r0, renders: end.renders });
      await page.screenshot({ path: join(OUT, `${tag}-9-after.png`) });

      // Disposal: leaving the table drops the renderer, and the cue layer frees all it holds.
      const disposedOk = await page.evaluate(({ f }) => {
        const i = window.__isle;
        i.cueTargets(7, "p1", [f.tide], performance.now() + 60_000);
        const made = new Set();
        let freed = 0;
        i.cues.group.traverse((o) => { for (const r of [o.geometry, o.material]) if (r && !made.has(r)) { made.add(r); r.addEventListener("dispose", () => freed++); } });
        i.dispose();
        return { freed, made: made.size, meshes: i.cues.group.children.length };
      }, { f });
      check(`${tag}: renderer disposal frees every cue geometry and material`, disposedOk.freed === disposedOk.made && disposedOk.made === 6 && disposedOk.meshes === 0, disposedOk);
      records.push(record);
    } finally {
      await ctx.close();
      await browser.close();
      browser = undefined;
    }
  }
  check("zero console errors", errors.length === 0, errors);
  const seatPairs = SEATS.map((c) => ({ seat: c, accentVsDark: +contrast(c, RIM.dark).toFixed(2), accentVsLight: +contrast(c, RIM.light).toFixed(2) }));
  writeFileSync(join(OUT, "measurements.json"), JSON.stringify({ fixture: { seed: 722, tide: f.tide, tideEdges: f.tideEdges, hex: f.hex, dune: f.dune, duneEdge: f.duneEdge }, seatPairs, records, fails, errors }, null, 2));
  console.log("bot-cues-prove: contrast of each seat's accent against the two rims (the 3:1 ground check is above)");
  for (const p of seatPairs) console.log(`  seat ${p.seat}: accent vs dark outline ${p.accentVsDark}:1, vs light rim ${p.accentVsLight}:1`);
  for (const r of records) for (const [k, v] of Object.entries(r.kinds)) console.log(`  ${r.width}x${r.height} ${r.reduce ? "reduce" : "motion"} ${k}: ${v.changed} of ${v.area} footprint pixels changed, median contrast against the board before ${v.medianContrastVsBefore}:1`);
  if (fails.length) { console.error(`bot-cues-prove: ${fails.length} of ${checks} checks failed`); process.exitCode = 1; }
  else console.log(`bot-cues-prove: ${checks} checks pass`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await vite.close();
}
