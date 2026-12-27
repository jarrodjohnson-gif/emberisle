// #1926 (#642): Bruno's rat runs to a robbery's victim and back with one plain card (src/lib/scene/rat-robbery.ts,
// docs/design/rat-robbery.md, "Route and presentation" and "Acceptance matrix").
//   Part 1 drives the rat layer alone on a virtual clock: the corner rule, the fixed phases, the wait for Bruno and its
//   expiry, one run at most, the newest replacing, the per-game watermark, cancels, an upgrade mid-run, picking, shadows,
//   the card's one look, no timers or sound in its source, and disposal.
//   Part 2 runs the real game and renderer in the browser at 1280x720 and 852x393: practice person, bot and fortune
//   thefts; the chosen victim among several and the lowest of its corners; every no-theft and rejected move; hotseat with a
//   handover; online seats and watchers (no rat); a rebuild, an upgrade, a new owner, a new destination, a hidden page, a
//   new island, the game's end and leaving; reduced motion (the rat stays put, turning it on mid-run ends the run); the
//   same sound clips with and without the rat; and no leaked geometry.
// Run: npm run rat-robbery-prove. `--dsf 2` takes the PR's pictures at device scale 2 (also with `--sizes`).
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8193;
const OUT = process.env.PROOF_ARTIFACT_DIR || "test-results/rat-robbery";
const arg = (flag) => { const i = process.argv.indexOf(flag); return i === -1 ? undefined : process.argv[i + 1]; };
const DSF = Number(arg("--dsf") ?? 1);
const SIZES = (arg("--sizes") ?? "1280x720,852x393").split(",").map((s) => s.split("x").map(Number));
const fails = [];
const errors = [];
let checks = 0;
const check = (name, ok, data) => {
  checks++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) fails.push(name);
};
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
let browser;
try {
  await vite.listen();
  const THREE = await vite.ssrLoadModule("three");
  const { RatRun, RAT_MS, SCURRY, BESIDE, CARD, victimCorner } = await vite.ssrLoadModule("/src/lib/scene/rat-robbery.ts");

  // ---- Part 1: the layer alone ----
  {
    check("design: out by 360 ms, card at 440 ms, home at 800 ms, a 1200 ms wait, a scurry of at most 0.04", RAT_MS.out === 360 && RAT_MS.card === 440 && RAT_MS.back === 800 && RAT_MS.wait === 1200 && SCURRY > 0 && SCURRY <= 0.04, { RAT_MS, SCURRY });

    // The corner rule: the victim's own buildings on the robbed hex, lowest id by code unit.
    const V = (id, playerId, hexes = ["h"], kind = "outpost", x = 0, z = 0) => ({ id, x, z, hexes, building: playerId ? { playerId, kind } : null, harbor: null });
    const corners = { robberHex: "h", vertices: [V("b", "p1"), V("a9", "p1", ["h"], "stronghold"), V("a10", "p1"), V("B", "p1"), V("A", "p2"), V("0", "p1", ["x"]), V("1", null)] };
    check("corner: lowest id by code unit among the victim's own buildings on the hex", victimCorner(corners, "p1", "h") === "B");
    corners.vertices.find((v) => v.id === "B").building = null;
    check("corner: code units, not numbers or locale (a10 before a9)", victimCorner(corners, "p1", "h") === "a10");
    check("corner: another seat's building never qualifies", victimCorner(corners, "p2", "h") === "A" && victimCorner(corners, "p3", "h") === null);
    check("corner: a building off the hex never qualifies", victimCorner(corners, "p1", "x") === "0" && victimCorner(corners, "p1", "zz") === null);
    corners.vertices = corners.vertices.filter((v) => v.id === "a9");
    check("corner: a stronghold counts as an outpost does", victimCorner(corners, "p1", "h") === "a9");
    check("corner: an empty victim id has none", victimCorner(corners, "", "h") === null);

    // A stub board: Bruno's shoulder at (0, 0.43, 0); the victim's corner 2 units along +x, ground 0.1.
    const shoulderRat = new THREE.Group();
    const bodyGeo = new THREE.BoxGeometry(0.02, 0.01, 0.01);
    const bodyMat = new THREE.MeshStandardMaterial();
    const freed = { body: 0, made: 0 };
    bodyGeo.addEventListener("dispose", () => freed.body++);
    bodyMat.addEventListener("dispose", () => freed.body++);
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    const SHOULDER = [0, 0.43, 0];
    const board = () => ({ robberHex: "h", phase: "main", vertices: [{ id: "c1", x: 2, z: 0, hexes: ["h"], building: { playerId: "p1", kind: "outpost" } }, { id: "c0", x: 0, z: 2, hexes: ["h"], building: { playerId: "p2", kind: "outpost" } }] });
    const scene = { state: board(), still: true, shoulder: (o) => o.set(...SHOULDER), ground: (id, o) => { const v = scene.state.vertices.find((x) => x.id === id); return v ? o.set(v.x, 0.1, v.z) : null; } };
    const rob = (seq, victimId = "p1", gameId = "g1") => ({ kind: "robbery", gameId, seq, actorId: "p0", victimId, hexId: "h", quantity: 1 });
    const rat = new RatRun(shoulderRat, body, 5.6);
    const tr = () => rat.traveller.position;
    const card = () => rat.card.visible;
    const shown = () => rat.group.visible;

    check("layer: nothing up before any robbery", !rat.busy && !shown() && shoulderRat.visible && rat.step(0, scene) === false);
    check("layer: a robbery is taken and waits", rat.queue(rob(1), 1000) && rat.busy && !rat.running);
    scene.still = false;
    check("layer: it waits while Bruno walks, asking for frames", rat.step(1500, scene) === true && !rat.running && shoulderRat.visible && !shown());
    check("layer: still waiting 1199 ms after it came", rat.step(2199, scene) === true && rat.busy);
    check("layer: dropped 1200 ms after it came if Bruno never stood still", rat.step(2200, scene) === false && !rat.busy && shoulderRat.visible);
    scene.still = true;
    check("layer: a dropped robbery never restarts", rat.step(2300, scene) === false && !rat.busy);
    check("layer: a robbery already seen in this game is refused", !rat.queue(rob(1), 2300) && !rat.queue(rob(0), 2300) && !rat.busy);

    // The phases.
    rat.queue(rob(2), 3000);
    scene.still = false;
    rat.step(3100, scene);
    scene.still = true;
    const S = 3400;
    check("layer: leaves once Bruno stands still", rat.step(S, scene) === true && rat.running && shown() && !shoulderRat.visible);
    const from = tr().clone();
    check("layer: starts at the shoulder rat's place", from.distanceTo(new THREE.Vector3(...SHOULDER)) < 1e-9, from.toArray());
    const to = rat.run.to.clone();
    check(`layer: stops ${BESIDE} short of the corner, on the line from Bruno, on its ground`, near(Math.hypot(2 - to.x, 0 - to.z), BESIDE) && near(to.z, 0) && near(to.y, 0.1), to.toArray());
    const span = Math.hypot(to.x - from.x, to.z - from.z);
    const flat = (p, a, b, u) => ({ d: Math.hypot(p.x - a.x, p.z - a.z) / span, lift: p.y - (a.y + (b.y - a.y) * u) });
    const out = [], back = [];
    let carriedOut = false, bareBack = false, facing = true;
    for (let e = 0; e < RAT_MS.back; e += 5) {
      rat.step(S + e, scene);
      const p = tr();
      const yaw = rat.traveller.rotation.y;
      const nose = [Math.cos(yaw), -Math.sin(yaw)];
      if (e < RAT_MS.out) {
        const u = e / RAT_MS.out;
        out.push({ u, ...flat(p, from, to, u) });
        if (card()) carriedOut = true;
        facing &&= nose[0] > 0.999;
      } else if (e >= RAT_MS.card) {
        const u = (e - RAT_MS.card) / (RAT_MS.back - RAT_MS.card);
        back.push({ u, ...flat(p, to, from, u) });
        if (!card()) bareBack = true;
        facing &&= nose[0] < -0.999;
      }
    }
    check("layer: out empty: no card on the way out", !carriedOut);
    check("layer: back with the card the whole way", !bareBack);
    check("layer: linear progress along a straight line, both ways", [...out, ...back].every((s) => near(s.d, s.u, 1e-9)));
    const lifts = [...out, ...back].map((s) => s.lift);
    check("layer: the scurry stays within 0 and 0.04 above the line between the two ends' heights", lifts.every((l) => l >= -1e-12 && l <= 0.04 + 1e-12) && Math.max(...lifts) > 0.01, { max: +Math.max(...lifts).toFixed(4) });
    check("layer: faces where it runs, out and back", facing);
    rat.step(S + 359, scene);
    check("layer: at 359 ms still running out, no card", !card() && tr().distanceTo(to) > 0);
    rat.step(S + 360, scene);
    check("layer: at 360 ms beside the building, no card", !card() && tr().distanceTo(to) < 1e-9);
    rat.step(S + 439, scene);
    check("layer: at 439 ms still paused, no card", !card() && tr().distanceTo(to) < 1e-9);
    rat.step(S + 440, scene);
    check("layer: at 440 ms the card shows, still beside the building", card() && tr().distanceTo(to) < 1e-9);
    rat.step(S + 799, scene);
    check("layer: at 799 ms nearly home with the card", card() && Math.hypot(tr().x - from.x, tr().z - from.z) < span * 0.01);
    check("layer: at 800 ms the run ends: traveller and card gone, the shoulder rat back", rat.step(S + 800, scene) === true && !rat.busy && !shown() && !card() && shoulderRat.visible);
    check("layer: after the end it asks for no frames", rat.step(S + 900, scene) === false);

    // One at most, newest wins, a watermark per game.
    const runAt = (r, t) => { rat.queue(r, t); rat.step(t, scene); };
    runAt(rob(3), 5000);
    check("control: a run is going", rat.running);
    check("layer: a newer robbery cancels the run and waits for its own start", rat.queue(rob(4), 5100) && !rat.running && rat.busy && shoulderRat.visible && !shown());
    check("layer: an older robbery is refused and keeps the newer one", !rat.queue(rob(3), 5100) && rat.pending.r.seq === 4);
    check("layer: a new game's first robbery is taken", rat.queue(rob(1, "p1", "g2"), 5200) && rat.pending.r.gameId === "g2");
    rat.reset();
    check("layer: a baseline cancels and forgets the watermark", !rat.busy && rat.queue(rob(1, "p1", "g2"), 5300));
    rat.cancel();

    // Cancels while waiting and while running; an upgrade keeps the run.
    const cancels = (label, change, pending = false) => {
      scene.state = board();
      scene.still = true;
      rat.reset();
      rat.queue(rob(10), 6000);
      if (!pending) rat.step(6000, scene);
      change();
      const r = rat.step(6100, scene);
      check(`layer: ${label}`, !rat.busy && !shown() && !card() && shoulderRat.visible, { r });
    };
    cancels("a new destination before it leaves drops it", () => (scene.state.robberHex = "h2"), true);
    cancels("a victim with no building on the hex before it leaves drops it", () => (scene.state.vertices[0].building = null), true);
    cancels("a new destination mid-run cancels it", () => (scene.state.robberHex = "h2"));
    cancels("Bruno walking again mid-run cancels it", () => (scene.still = false));
    cancels("the building gone mid-run cancels it", () => (scene.state.vertices[0].building = null));
    cancels("a new owner of the building mid-run cancels it", () => (scene.state.vertices[0].building.playerId = "p2"));
    cancels("a missing board mid-run cancels it", () => (scene.state = null));
    scene.state = board();
    rat.reset();
    runAt(rob(11), 7000);
    rat.step(7300, scene);
    rat.card.visible = true;
    scene.state.vertices[0].building.kind = "stronghold";
    rat.step(7500, scene);
    check("layer: an upgrade of the same corner keeps the run and its card", rat.running && card() && shown());
    rat.cancel();
    check("layer: cancel removes the card at once and brings the shoulder rat back", !card() && !shown() && shoulderRat.visible && !rat.busy);

    // Picking, shadows, the card, no per-frame allocation.
    runAt(rob(12), 8000);
    rat.step(8500, scene);
    rat.group.updateMatrixWorld(true);
    const ray = new THREE.Raycaster(new THREE.Vector3(tr().x, 5, tr().z), new THREE.Vector3(0, -1, 0));
    check("layer: no raycast hits the traveller or the card", ray.intersectObject(rat.group, true).length === 0);
    const objs = [];
    rat.group.traverse((o) => objs.push(o));
    check("layer: nothing in it casts or receives a shadow", objs.every((o) => !o.castShadow && !o.receiveShadow));
    const mats = objs.filter((o) => o.material).map((o) => o.material);
    check("layer: the traveller borrows the shoulder rat's geometry and material", objs.some((o) => o.geometry === bodyGeo && o.material === bodyMat && o.scale.x === 5.6));
    const c = rat.card;
    check("layer: the card is one box with one opaque material, no texture, the same colour on every face", c.geometry.type === "BoxGeometry" && !Array.isArray(c.material) && !c.material.map && !c.material.transparent && c.material.opacity === 1 && `#${c.material.color.getHexString()}` === CARD.color && c.geometry.groups.length <= 6 && !c.geometry.attributes.color, { color: c.material.color.getHexString(), size: CARD.size });
    check("layer: one traveller, one card, one group", objs.length === 4 && mats.length === 2);
    const ids = () => { const s = []; rat.group.traverse((o) => s.push(o.uuid, o.geometry?.uuid, o.material?.uuid)); return s.join(); };
    const before = ids();
    for (let k = 0; k < 4; k++) { rat.reset(); runAt(rob(20 + k, k % 2 ? "p1" : "p2", `g${k}`), 9000 + k * 1000); for (let e = 0; e <= 800; e += 16) rat.step(9000 + k * 1000 + e, scene); }
    check("layer: later robberies reuse the same objects; no per-frame allocation", ids() === before && c === rat.card);
    rat.dispose();
    check("layer: dispose leaves Bruno's geometry and material alone and the shoulder rat shown", freed.body === 0 && shoulderRat.visible);
    let made = 0, gone = 0;
    for (let k = 0; k < 5; k++) {
      const r = new RatRun(new THREE.Group(), body, 5.6);
      r.group.traverse((o) => { if (o !== r.traveller.children[0] && o.geometry) { made += 2; o.geometry.addEventListener("dispose", () => gone++); o.material.addEventListener("dispose", () => gone++); } });
      r.queue(rob(1), 0); r.step(0, scene); r.step(300, scene);
      r.dispose();
    }
    check("layer: five robbery/dispose cycles free every card geometry and material once", made === 10 && gone === 10, { made, gone });

    // The source: no timers, no frame loop, no sound.
    const src = readFileSync(new URL("../src/lib/scene/rat-robbery.ts", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
    check("source: no timer, interval, frame loop or listener of its own", !/setTimeout|setInterval|requestAnimationFrame|addEventListener/.test(src));
    check("source: no sound, audio or haptics", !/sound|Audio|play\(|haptic/i.test(src));
    check("source: imports three and types only", [...src.matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]).every((m) => m === "three" || src.includes(`import type { `) && /types|robbery/.test(m)));
  }

  // ---- Part 2: the real game ----
  const { createGame } = await vite.ssrLoadModule("/src/lib/game/board.ts");
  const { applyAction } = await vite.ssrLoadModule("/src/lib/game/rules.ts");
  const { RESOURCES } = await vite.ssrLoadModule("/src/lib/game/types.ts");
  const zero = () => Object.fromEntries(RESOURCES.map((r) => [r, 0]));
  const island = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 1926 });
  // The robbed hex: a land away from the wayfarer, so Bruno walks first. Its ring of corners in their board order.
  const hex = island.hexes.find((h) => h.id !== island.robberHex && h.terrain !== "waste" && h.terrain !== "sea" && island.vertices.filter((v) => v.hexes.includes(h.id)).length === 6).id;
  const ring = island.vertices.filter((v) => v.hexes.includes(hex)).map((v) => v.id);
  let seq = 100;
  // Tide (p1) holds two corners (unless `tide` is false) of the hex, Dune (p2) one; both hold cards unless told otherwise.
  function fixture({ phase = "robber", current = "p0", hands = { p1: { grain: 2 }, p2: { ore: 1 } }, wayfarerMode, kinds, tide = true } = {}) {
    const g = structuredClone(island);
    g.rollOff = null;
    g.phase = phase;
    g.current = current;
    g.dice = [3, 4];
    g.turn = 9;
    if (wayfarerMode) g.wayfarerMode = wayfarerMode;
    for (const v of g.vertices) v.building = null;
    const put = (i, playerId) => (g.vertices.find((v) => v.id === ring[i]).building = { playerId, kind: "outpost" });
    if (tide) {
      put(0, "p1");
      put(3, "p1");
    }
    put(1, "p2");
    for (const p of g.players) {
      p.resources = { ...zero(), ...(hands[p.id] ?? {}) };
      if (kinds?.[p.id]) p.kind = kinds[p.id];
    }
    // Bruno starts one hex away (one 300 ms hop), so a slow software GPU still brings him there inside the 1200 ms wait.
    g.robberHex = start;
    g.seq = seq += 10;
    return g;
  }
  // Dune's corner's other land hex: beside the robbed hex.
  const start = island.vertices.find((v) => v.id === ring[1]).hexes.find((h) => h !== hex && island.hexes.some((x) => x.id === h && x.terrain !== "sea"));
  const tideCorner = [ring[0], ring[3]].sort()[0];
  const duneCorner = ring[1];
  mkdirSync(OUT, { recursive: true });

  for (const [width, height] of SIZES) {
    const tag = `${width}x${height}`;
    const mobile = width < 900;
    browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: DSF, isMobile: mobile, hasTouch: mobile, reducedMotion: "no-preference" });
    try {
      await ctx.addInitScript(() => {
        localStorage.setItem("emberisle-water", "simple");
        // A clock the proof can hold still; null is the real one.
        const real = performance.now.bind(performance);
        window.__frozen = null;
        window.__realNow = real;
        performance.now = () => window.__frozen ?? real();
        // Every clip started, by file.
        window.__clips = [];
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () { window.__clips.push(this.src.replace(/^.*\/audio\//, "")); return play.call(this); };
      });
      const page = await ctx.newPage();
      page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|NotAllowedError|NotSupportedError|play\(\) request/.test(m.text())) errors.push(`${tag}: ${m.text()}`); });
      page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle, null, { timeout: STEP_MS });
      await page.getByRole("button", { name: "Play with bots", exact: true }).click();
      await page.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state, null, { timeout: STEP_MS });
      await page.evaluate(async () => { const s = await import("/src/lib/sound.ts"); s.setMusicOn(false); window.__sound = s; });
      // Each frame: did a rat run, and the most robberies taken. A route the proof never saw would still be counted.
      await page.evaluate(() => {
        const i = window.__isle;
        const queue = i.rat.queue.bind(i.rat);
        window.__taken = 0;
        i.rat.queue = (r, now) => {
          const at = { r, running: i.rat.running, walk: !!i.walk, seq: window.__emberisle.getState().state?.seq };
          const ok = queue(r, now);
          if (ok) { window.__taken++; window.__last = at; }
          // #2185: after holdNext(), the clock stops at the robbery's arrival; startRun moves it on.
          if (ok && window.__holdNext) { window.__holdNext = false; window.__frozen = window.__heldAt = now; }
          return ok;
        };
        window.__ran = 0;
        const watch = () => { if (i.rat.running) window.__ran++; requestAnimationFrame(watch); };
        watch();
      });
      const g = (fn, a) => page.evaluate(fn, a);
      const load = (state, extra = {}) => g(({ state, extra }) => { window.__emberisle.setState({ state, pendingSteal: null, error: null, buildMode: "none", ...extra }); window.__taken = 0; window.__ran = 0; window.__clips = []; }, { state, extra });
      const settled = () => page.waitForFunction(() => { const i = window.__isle; return !i.walk && !i.rat.busy && i.landReady && !i.refitDue; }, null, { timeout: STEP_MS });
      const act = (action, actor) => g(({ action, actor }) => window.__emberisle.getState().dispatch(action, actor), { action, actor });
      // #2185: the rat drops a robbery 1200 ms after it arrives if Bruno's walk has not ended by then. The walk ends only on a
      // drawn frame, and on CI's software GPU those frames came too late. So holdNext() before the theft stops the clock as
      // the robbery arrives, and startRun moves it just past the end of Bruno's walk, still inside the wait. It reads the end
      // on the renderer's own clock, last read at `lastFrame`, so it checks again until a drawn frame ends the walk. It then
      // waits for the run to leave, with the clock held still, so a slow frame cannot end the run first.
      const holdNext = () => g(() => (window.__holdNext = true));
      const startRun = () => page.waitForFunction(() => {
        const i = window.__isle, w = i.walk;
        if (i.rat.running) return true;
        if (w && window.__heldAt != null) window.__frozen = Math.max(window.__frozen, i.lastFrame + (w.start + w.dur - i.clock.getElapsed()) * 1000 + 1);
        return false;
      }, null, { timeout: STEP_MS });
      const idle = (ms = 1600) => page.waitForTimeout(ms);
      const ratState = () => g(() => { const i = window.__isle, r = i.rat; return { busy: r.busy, running: r.running, shown: r.group.visible, card: r.card.visible, shoulder: i.bruno.rat.visible, taken: window.__taken, ran: window.__ran }; });
      const noRun = async (label, fn) => {
        await fn();
        await idle();
        const s = await ratState();
        check(`${tag}: ${label}: no robbery taken, no rat ran, the rat on his shoulder`, s.taken === 0 && s.ran === 0 && !s.busy && !s.shown && s.shoulder, s);
      };
      // Hold the clock still and pose the run at `e` ms after it left; draw two frames.
      const thaw = () => g(() => { window.__frozen = window.__heldAt = null; });
      const poseAt = (e) => g(async (e) => {
        const i = window.__isle;
        if (i.rat.run) i.rat.run.start = window.__frozen - e;
        const r = i.renders;
        i.wake();
        await new Promise((ok) => { const f = () => (i.renders >= r + 2 ? ok() : requestAnimationFrame(f)); f(); });
        const p = i.rat.traveller.position;
        return { running: i.rat.running, shown: i.rat.group.visible, card: i.rat.card.visible, shoulder: i.bruno.rat.visible, at: p.toArray(), from: i.rat.run?.from.toArray(), to: i.rat.run?.to.toArray() };
      }, e);
      const cornerAt = (id) => g((id) => { const s = window.__isle.lastState, v = s.vertices.find((x) => x.id === id); return [v.x, v.z]; }, id);
      const flatDist = (a, b) => Math.hypot(a[0] - b[0], a[a.length === 3 ? 2 : 1] - b[b.length === 3 ? 2 : 1]);

      // Practice, a person's theft from Tide.
      await load(fixture());
      await settled();
      // The rat effect's own objects, geometries and materials, by id, and whether its card's were ever freed. The renderer's
      // total geometry count would measure the land still loading on a slow GPU (CI read 5 there before the first draw).
      const ratOwn = () => g(() => {
        const i = window.__isle, ids = [];
        i.rat.group.traverse((o) => ids.push(`${o.type}:${o.uuid}:${o.geometry?.uuid ?? ""}:${o.material?.uuid ?? ""}`));
        return ids.join(",");
      });
      const own0 = await ratOwn();
      await g(() => { const c = window.__isle.rat.card; window.__cardFreed = 0; c.geometry.addEventListener("dispose", () => window.__cardFreed++); c.material.addEventListener("dispose", () => window.__cardFreed++); });
      const look = () => g(() => {
        const i = window.__isle, cam = i.cam();
        cam.updateMatrixWorld();
        return {
          picks: i.pickables.map((o) => `${o.userData.kind}:${o.userData.id}`).sort().join(),
          ratPickable: i.pickables.some((o) => { let x = o; while (x) { if (x === i.rat.group) return true; x = x.parent; } return false; }),
          ownLayer: i.scene.children.includes(i.rat.group) && !i.pieces.children.includes(i.rat.group) && !i.marks.children.includes(i.rat.group),
          camera: [...cam.projectionMatrix.elements, ...cam.matrixWorld.elements].map((n) => +n.toFixed(9)).join(),
          pieces: i.pieces.children.map((o) => `${o.position.toArray().map((n) => n.toFixed(5))}|${o.scale.toArray().map((n) => n.toFixed(5))}`).sort().join(),
          bruno: i.wayfarer.position.toArray().map((n) => n.toFixed(6)).join(),
          marks: i.marks.children.length,
        };
      });
      check(`${tag}: control: the wayfarer phase, Bruno elsewhere, the rat on his shoulder`, await g((hex) => window.__isle.lastState.robberHex !== hex && window.__isle.bruno.rat.visible, hex));
      await g(() => (window.__clips = []));
      await holdNext();
      const res = await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
      const right = await g(() => ({ walk: !!window.__isle.walk, ...{ busy: window.__isle.rat.busy, running: window.__isle.rat.running }, r: window.__isle.rat.pending?.r }));
      check(`${tag}: practice person: the theft commits and its robbery is taken at once`, res.ok && right.busy && right.r?.victimId === "p1" && right.r?.hexId === hex, right);
      check(`${tag}: practice person: the rat waits on his shoulder while Bruno walks`, right.walk && !right.running);
      await startRun();
      const left = await g(() => ({ walk: !!window.__isle.walk }));
      check(`${tag}: practice person: the rat leaves only once Bruno's walk is done`, !left.walk);
      const lookBefore = await look();
      const at = {};
      for (const e of [0, 180, 359, 360, 439, 440, 620, 799]) at[e] = await poseAt(e);
      const corner = await cornerAt(tideCorner);
      const other = await cornerAt([ring[0], ring[3]].sort()[1]);
      check(`${tag}: practice person: starts at the shoulder`, flatDist(at[0].at, at[0].from) < 1e-6 && near(at[0].at[1], at[0].from[1]));
      check(`${tag}: practice person: runs to Tide's lowest-id corner of the hex and stops beside it`, near(flatDist(at[360].to, corner), BESIDE, 1e-4) && flatDist(at[360].to, other) > BESIDE + 0.1, { to: at[360].to, corner, tideCorner });
      check(`${tag}: practice person: out empty, paused with no card until 440 ms`, [0, 180, 359, 360, 439].every((e) => at[e].running && !at[e].card && !at[e].shoulder));
      check(`${tag}: practice person: the card shows at 440 ms and rides home`, [440, 620, 799].every((e) => at[e].running && at[e].card));
      check(`${tag}: practice person: half way at 180 ms and at 620 ms`, near(flatDist(at[180].at, at[180].from) / flatDist(at[180].to, at[180].from), 0.5, 1e-6) && near(flatDist(at[620].at, at[620].to) / flatDist(at[620].to, at[620].from), 0.5, 1e-6));
      const lookDuring = await look();
      check(`${tag}: practice person: Bruno, the camera, the pieces, the marks and the pick volumes do not move`, JSON.stringify(lookDuring) === JSON.stringify(lookBefore));
      check(`${tag}: practice person: its own scene layer, never pickable`, lookDuring.ownLayer && !lookDuring.ratPickable);
      // Visible on screen: the same frozen frame with and without the traveller.
      await poseAt(620);
      const { box, ppu } = await g(() => { const i = window.__isle, p = i.rat.traveller.position, s = i.screenAt(p.x, p.y + 0.03, p.z), ppu = i.pxPerUnit(p.x, p.y, p.z), k = Math.max(14, ppu * 0.15); return { ppu, box: { x: Math.max(0, s.x - k), y: Math.max(0, s.y - k), width: 2 * k, height: 2 * k } }; });
      const withRat = await page.screenshot({ clip: box });
      await g(async () => { const i = window.__isle; i.rat.group.visible = false; const r = i.renders; i.wake(); await new Promise((ok) => { const f = () => (i.renders >= r + 2 ? ok() : requestAnimationFrame(f)); f(); }); });
      const without = await page.screenshot({ clip: box });
      await g(() => (window.__isle.rat.group.visible = true));
      const changed = await g(async ({ a, b }) => {
        const px = async (b64) => { const img = new Image(); await new Promise((ok) => { img.onload = ok; img.src = `data:image/png;base64,${b64}`; }); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const x = c.getContext("2d"); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height).data; };
        const p = await px(a), q = await px(b);
        let n = 0;
        for (let k = 0; k < p.length; k += 4) if (Math.max(Math.abs(p[k] - q[k]), Math.abs(p[k + 1] - q[k + 1]), Math.abs(p[k + 2] - q[k + 2])) >= 40) n++;
        return n;
      }, { a: withRat.toString("base64"), b: without.toString("base64") });
      // The bar scales with the board: at least 30% of the card's own area on screen (the rat adds to it).
      const cardPx = CARD.size[0] * CARD.size[2] * (ppu * DSF) ** 2;
      check(`${tag}: practice person: the rat and its card show on screen on the way home`, changed >= 0.3 * cardPx, { changedPixels: changed, cardPx: Math.round(cardPx), ppu: +ppu.toFixed(1), box });
      const end = await poseAt(800);
      check(`${tag}: practice person: at 800 ms the traveller and card are gone and the shoulder rat is back`, !end.running && !end.shown && !end.card && end.shoulder);
      await thaw();
      const cardLook = (await g(() => { const m = window.__isle.rat.card.material; return `${m.color.getHexString()}|${m.map}|${m.transparent}|${JSON.stringify(window.__isle.rat.card.geometry.parameters)}`; }));
      await settled();

      // #2185: a GPU slower than CI's. Every frame takes 700 ms, so on the real clock the 1200 ms wait ran out before a frame
      // ended Bruno's walk, and the rat never left. With the clock held at the theft, it leaves once his walk is done.
      await load(fixture());
      await settled();
      await g(() => { const r = window.__isle.renderer, render = r.render; window.__render = render; r.render = (...a) => { const t = window.__realNow(); while (window.__realNow() - t < 700); return render.apply(r, a); }; });
      await holdNext();
      await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
      await startRun();
      const slow = await g(() => { const i = window.__isle; i.renderer.render = window.__render; return { walk: !!i.walk, running: i.rat.running, at: performance.now() - window.__heldAt }; });
      check(`${tag}: 700 ms frames: the rat still leaves, once Bruno's walk is done`, slow.running && !slow.walk && slow.at < RAT_MS.wait, slow);
      await poseAt(800);
      await thaw();
      await settled();

      // Practice, a bot's theft (Tide robs Dune), through the bots' own turn: the record comes before any rat moves. Only
      // Dune holds a building and cards, so the bot's best hex is Dune's.
      await holdNext();
      await load(fixture({ current: "p1", hands: { p2: { wool: 3 } }, tide: false }));
      await page.waitForFunction(() => window.__taken > 0, null, { timeout: STEP_MS });
      const bot = await g(() => window.__last);
      check(`${tag}: practice bot: its theft is taken after the store holds it, while Bruno walks, before any rat moves`, bot.r.actorId === "p1" && bot.r.victimId === "p2" && bot.r.seq === bot.seq && bot.walk && !bot.running, bot);
      await startRun();
      const botAt = await poseAt(360);
      check(`${tag}: practice bot: the rat runs to Dune's corner`, near(flatDist(botAt.to, await cornerAt(duneCorner)), BESIDE, 1e-4));
      check(`${tag}: practice bot: never a cue mesh of its own (#722's layer is apart)`, await g(() => !window.__isle.cues.group.children.some((c) => c === window.__isle.rat.group) && window.__isle.rat.group.parent === window.__isle.scene));
      await poseAt(800);
      await thaw();
      await settled();

      // The chosen victim among several.
      await load(fixture());
      await settled();
      await holdNext();
      await act({ type: "moveRobber", hexId: hex, stealFrom: "p2" });
      await startRun();
      const pick = await poseAt(360);
      check(`${tag}: several victims: only the chosen one (Dune) gets the rat, never Tide`, near(flatDist(pick.to, await cornerAt(duneCorner)), BESIDE, 1e-4) && flatDist(pick.to, corner) > BESIDE + 0.1);
      await poseAt(800);
      await thaw();
      await settled();

      // A Wayfarer fortune's theft: the same run and the same card as a theft of grain.
      { const f = fixture({ phase: "main", hands: { p1: { ore: 1 } } }); f.players[0].hidden.knight = 1; await load(f); }
      await settled();
      await holdNext();
      const kn = await act({ type: "playKnight", hexId: hex, stealFrom: "p1" });
      await startRun();
      const knAt = await poseAt(500);
      const knCard = await g(() => { const m = window.__isle.rat.card.material; return `${m.color.getHexString()}|${m.map}|${m.transparent}|${JSON.stringify(window.__isle.rat.card.geometry.parameters)}`; });
      check(`${tag}: fortune theft: the same run to Tide's corner, carrying the card`, kn.ok && knAt.card && near(flatDist(knAt.to, corner), BESIDE, 1e-4));
      check(`${tag}: fortune theft of ore and a theft of grain show the very same card`, knCard === cardLook, { knCard, cardLook });
      await poseAt(800);
      await thaw();
      await settled();

      // No theft, no rat.
      await load(fixture({ hands: {} }));
      await settled();
      await noRun("a move beside empty victims", () => act({ type: "moveRobber", hexId: hex, stealFrom: null }));
      await load(fixture());
      await settled();
      await noRun("two victims and no pick", () => act({ type: "moveRobber", hexId: hex, stealFrom: null }));
      await load(fixture());
      await settled();
      await noRun("a rejected move onto the same hex", () => g(() => window.__emberisle.getState().dispatch({ type: "moveRobber", hexId: window.__emberisle.getState().state.robberHex, stealFrom: null })));
      { const f = fixture({ phase: "main", wayfarerMode: "off" }); f.players[0].hidden.knight = 1; await load(f); }
      await settled();
      await noRun("a Wayfarer fortune with the wayfarer off", () => act({ type: "playKnight", hexId: "", stealFrom: null }));
      { const f = fixture({ phase: "main", hands: {} }); f.players[0].hidden.knight = 1; await load(f); }
      await settled();
      await noRun("a Wayfarer fortune beside empty victims", () => act({ type: "playKnight", hexId: hex, stealFrom: null }));
      await load(fixture());
      await settled();
      await noRun("first load of a board that already shows a theft", () => { const f = fixture(); const r = applyAction(f, "p0", { type: "moveRobber", hexId: hex, stealFrom: "p1" }); return load(r.state); });

      // Cancels on the real renderer, each mid-run unless said.
      const midRun = async (label, change, wait = false) => {
        await load(fixture());
        await settled();
        if (!wait) await holdNext();
        await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
        if (!wait) await startRun();
        await change();
        await page.waitForTimeout(150);
        const s = await ratState();
        check(`${tag}: ${label}: the run ends at once, the card gone, the shoulder rat back`, !s.busy && !s.shown && !s.card && s.shoulder, s);
        await thaw();
        await idle(900);
        const s2 = await ratState();
        check(`${tag}: ${label}: and it never comes back`, !s2.busy && !s2.running, s2);
        await settled().catch(() => {});
      };
      const push = (fn) => g((src) => { const st = structuredClone(window.__emberisle.getState().state); new Function("st", src)(st); st.seq += 1; window.__emberisle.setState({ state: st }); }, fn);
      await midRun("a new destination before the rat leaves", () => push(`st.robberHex = ${JSON.stringify(island.robberHex)};`), true);
      await midRun("a new destination mid-run", () => push(`st.robberHex = ${JSON.stringify(island.robberHex)};`));
      await midRun("a new owner of the building mid-run", () => push(`st.vertices.find((v) => v.id === ${JSON.stringify(tideCorner)}).building.playerId = "p3";`));
      await midRun("the building gone mid-run", () => push(`st.vertices.find((v) => v.id === ${JSON.stringify(tideCorner)}).building = null;`));
      await midRun("a hidden page", () => g(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); delete document.hidden; }));
      await midRun("a new island", () => g((st) => { st.seq = 9999; window.__emberisle.setState({ state: st }); }, createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 2601 })));
      await midRun("the game's end", () => push(`st.phase = "over"; st.winner = "p0";`));
      await midRun("leaving for the title", () => g(() => window.__emberisle.getState().goTitle()));
      await page.getByRole("button", { name: "Play with bots", exact: true }).click().catch(() => {});
      await page.waitForFunction(() => window.__emberisle.getState().screen === "play", null, { timeout: STEP_MS });

      // A rebuild and an upgrade mid-run keep it, on the same corner.
      await load(fixture());
      await settled();
      await holdNext();
      await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
      await startRun();
      await poseAt(200);
      await push(`st.vertices.find((v) => v.id === ${JSON.stringify(tideCorner)}).building.kind = "stronghold"; st.edges.find((e) => !e.path).path = "p2";`);
      const up = await poseAt(500);
      check(`${tag}: an upgrade and a rebuild mid-run keep the run, the card and the same corner`, up.running && up.card && near(flatDist(up.to, corner), BESIDE, 1e-4) && (await g(() => window.__isle.pieces.children.length)) > 0);
      await poseAt(800);
      await thaw();
      await settled();

      // Rapid robberies: one at most, the newest.
      const rapid = await g(({ hex }) => {
        const i = window.__isle, s = window.__emberisle.getState().state;
        const r = (seq) => ({ kind: "robbery", gameId: "rapid", seq, actorId: "p0", victimId: "p1", hexId: hex, quantity: 1 });
        const a = i.robbery(r(s.seq + 1)), b = i.robbery(r(s.seq + 2)), c = i.robbery(r(s.seq + 1));
        const out = { a, b, c, pending: i.rat.pending?.r.seq, want: s.seq + 2 };
        i.rat.reset();
        return out;
      }, { hex });
      check(`${tag}: rapid robberies: the newest replaces the older and an older one is refused`, rapid.a && rapid.b && !rapid.c && rapid.pending === rapid.want, rapid);

      // Sound: the same clips with the rat and without it, and none at all muted.
      const clips = async (reduce) => {
        await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
        await load(fixture());
        await settled();
        await g(() => (window.__clips = []));
        await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
        await idle(1800);
        return g(() => ({ clips: window.__clips.filter((c) => !/music|ambience|sea/i.test(c)), ran: window.__ran }));
      };
      const withRatClips = await clips(false);
      const calmClips = await clips(true);
      check(`${tag}: sound: a theft starts the same clips with the rat as without it`, withRatClips.ran > 0 && calmClips.ran === 0 && JSON.stringify(withRatClips.clips) === JSON.stringify(calmClips.clips), { withRat: withRatClips, without: calmClips });
      check(`${tag}: sound: a theft is heard at all, with the rat and without it`, withRatClips.clips.length > 0 && calmClips.clips.length > 0, { withRat: withRatClips.clips, without: calmClips.clips });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await g(() => window.__sound.setMuted(true));
      const muted = await clips(false);
      await g(() => window.__sound.setMuted(false));
      await idle(400);
      check(`${tag}: sound: muted, the rat runs and nothing plays, now or after unmuting`, muted.ran > 0 && muted.clips.length === 0 && (await g(() => window.__clips.filter((c) => !/music|ambience|sea/i.test(c)).length)) === 0, muted);

      // Reduced motion: the rat stays put; turning it on mid-run ends the run; turning it off replays nothing.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await load(fixture());
      await settled();
      await noRun("reduced motion", () => act({ type: "moveRobber", hexId: hex, stealFrom: "p1" }));
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await idle(600);
      check(`${tag}: reduced motion off again: nothing replays`, (await ratState()).ran === 0);
      await midRun("reduced motion turned on mid-run", () => page.emulateMedia({ reducedMotion: "reduce" }));
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await settled();
      const own1 = await ratOwn();
      const freedCard = await g(() => window.__cardFreed);
      check(`${tag}: after every run the rat holds exactly the objects, geometry and materials it had before them`, own1 === own0 && own0.split(",").length === 4 && freedCard === 0, { objects: own0.split(",").length, same: own1 === own0, cardFreed: freedCard });

      // Online seats and watchers: today's snapshots carry no robbery, so no rat, even with a local intent.
      for (const spectator of [false, true]) {
        const who = spectator ? "online watcher" : "online seat";
        await load(fixture(), { mode: "online", spectator, net: null, localId: spectator ? "" : "p0" });
        await settled();
        await noRun(`${who}: a snapshot with a theft in it (robber moved, a card lost and gained, a sequence step)`, () => { const r = applyAction(fixture(), "p0", { type: "moveRobber", hexId: hex, stealFrom: "p1" }); r.state.seq = seq += 10; return g((state) => window.__emberisle.setState({ state }), r.state); });
        if (!spectator) await noRun(`${who}: a local wayfarer intent`, () => act({ type: "moveRobber", hexId: hex, stealFrom: "p1" }));
      }
      await g(() => window.__emberisle.getState().goTitle());

      // Hotseat: a theft runs; a handover while it waits cancels it.
      await page.getByRole("button", { name: "Pass and play", exact: true }).click();
      await page.waitForFunction(() => window.__emberisle.getState().mode === "hotseat" && window.__emberisle.getState().state, null, { timeout: STEP_MS });
      const hot = (f) => load(f, { localId: f.current });
      await hot(fixture({ kinds: { p1: "human", p2: "human", p3: "human" } }));
      await settled();
      await holdNext();
      await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
      await startRun();
      const hotAt = await poseAt(620);
      check(`${tag}: hotseat: a theft sends the rat, carrying the same plain card`, hotAt.card && near(flatDist(hotAt.to, corner), BESIDE, 1e-4) && (await g(() => { const m = window.__isle.rat.card.material; return `${m.color.getHexString()}|${m.map}|${m.transparent}|${JSON.stringify(window.__isle.rat.card.geometry.parameters)}`; })) === cardLook);
      // The PR's frame strip (with --dsf 2): the whole screen, and a close crop round the route.
      if (DSF > 1) {
        const crop = await g(() => {
          const i = window.__isle, r = i.rat.run, a = i.screenAt(r.from.x, r.from.y, r.from.z), b = i.screenAt(r.to.x, r.to.y, r.to.z);
          const x = Math.max(0, Math.min(a.x, b.x) - 60), y = Math.max(0, Math.min(a.y, b.y) - 60);
          return { x, y, width: Math.min(innerWidth - x, Math.abs(a.x - b.x) + 120), height: Math.min(innerHeight - y, Math.abs(a.y - b.y) + 120) };
        });
        for (const e of [0, 180, 400, 440, 620, 790]) {
          await poseAt(e);
          await page.screenshot({ path: join(OUT, `${tag}-${String(e).padStart(3, "0")}ms.png`) });
          await page.screenshot({ path: join(OUT, `${tag}-${String(e).padStart(3, "0")}ms-close.png`), clip: crop });
        }
      }
      await poseAt(800);
      await thaw();
      await settled();
      await hot(fixture({ kinds: { p1: "human", p2: "human", p3: "human" } }));
      await settled();
      await act({ type: "moveRobber", hexId: hex, stealFrom: "p1" });
      const handed = await act({ type: "endTurn" });
      await idle();
      const hs = await ratState();
      check(`${tag}: hotseat: a handover while the rat waits cancels it, and it never runs`, handed.ok && hs.taken === 1 && hs.ran === 0 && !hs.busy && hs.shoulder, { handed: handed.ok, hs });
    } finally {
      await browser.close();
      browser = null;
    }
  }
} catch (e) {
  console.error(e);
  fails.push(String(e));
} finally {
  await browser?.close();
  await vite.close();
}
if (errors.length) {
  for (const e of errors) console.log(`FAIL page error: ${e}`);
  fails.push("page errors");
}
console.log(fails.length ? `rat-robbery-prove: ${fails.length} failed of ${checks}` : `rat-robbery-prove: all ${checks} checks pass`);
process.exit(fails.length ? 1 : 0);
