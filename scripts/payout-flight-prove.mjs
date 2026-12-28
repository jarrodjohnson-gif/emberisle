// #1923 (docs/design/payout-flight.md): payout goods fly from each paying hex to the local hand's card.
// Part 1 runs the pure planner on hand-built grants: one per fixture row that needs no browser (grouping, partial and short
// payments, invalid and opponent grants, a missing corner, the 24 cap and the 840 ms bound).
// Part 2 plays real rolls through the store's dispatch on a hotseat table at three sizes (desktop 1280x720@1, phone portrait
// 390x844@2 and phone landscape 844x390@2), records every overlay frame and checks: the goods start at the paying hex, wait
// for the roll moment to leave, land on the matching resource icon within 840 ms, and the hand counts equal the canonical
// grants. Then, at 390x844: the effect on and off give the same state, sound calls and roll-moment timing; an opponent's
// payout, a hotseat handover, a hidden page, a resize and a live reduced-motion switch draw or keep nothing; and a page that
// starts with reduced motion never loads or draws a good.
// Screenshots (mid-flight and landed) go to PAYOUT_SHOTS when set.
// Every virtual frame waits for CI's software GL to finish drawing (about half a second there), so CI runs the proof in three
// parts on two browser-b legs, each well inside the job's 30 minutes: `sizes` (part 1 and the three sizes, npm run
// payout-flight-prove), `cancel` (effect on/off, opponent, handover, hidden page: payout-flight-cancel-prove) and `life`
// (a late soft-shadow chunk, resize, live reduced motion, newer roll, snapshot jump, disposal, a reduced-motion start:
// payout-flight-life-prove).
// #3235: `coin` (payout-coin-prove): at 390x844 and 844x390 every good flies on a white coin rimmed in its tray colour, read
// from the screenshot's own pixels over each land it leaves.
// With no part named, all four run.
// #2573: the sizes part also runs on the iPhone Duo (890x626, 626x890, 678x466, 466x678), the SE-class sideways phone
// (568x320) and the 320x568 phone, each touch with its safe-area insets. `--sizes=WxH,...` picks which sizes the sizes part
// plays. The Duo's inner screen takes about 6.5 minutes a size in CI, so payout-flight-sizes2-prove (890x626) and
// payout-flight-sizes3-prove (626x890) run alone, and payout-flight-sizes4-prove (678x466, 466x678, 320x568, 568x320) takes
// the rest, each on its own browser-b leg. With --sizes the planner checks (part 1) are left to the default run; with no
// flag, the first three.
import { mkdirSync } from "node:fs";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { pauseHealthClock } from "./health-clock.mjs";

const PART_NAMES = ["sizes", "cancel", "life", "coin"];
const PARTS = process.argv[2] ? [process.argv[2]] : PART_NAMES;
if (!PARTS.every((x) => PART_NAMES.includes(x))) throw new Error(`unknown part ${process.argv[2]}; one of ${PART_NAMES.join(", ")}`);
// #2573: `sizes --sizes=WxH,...`; the part name stays first.
const SIZES_ARG = process.argv.slice(3).find((x) => x.startsWith("--sizes="))?.slice(8).split(",").filter(Boolean);
const fails = [];
const ok = (cond, msg) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) fails.push(msg);
};

// ---------- Part 1: the planner ----------
const P = await import("../src/lib/scene/payout-flight.ts");
if (PARTS.includes("sizes") && !SIZES_ARG) {
  const hexes = ["h1", "h2", "h3"].map((id) => ({ id, terrain: "wool", pip: 6, q: 0, r: 0 }));
  const vertices = [
    { id: "v1", x: 1, z: 0, hexes: ["h1"] },
    { id: "v2", x: 0, z: 1, hexes: ["h2"] },
    { id: "v9", x: 0, z: 1, hexes: ["h3"] },
  ];
  const players = [{ id: "me" }, { id: "op" }];
  const st = (lastProduction) => ({ hexes, vertices, players, lastProduction });
  const yes = () => true;
  const plan = (grants, seat = "me") => {
    const g = P.planGroups(st(grants), seat);
    return { g, goods: P.planGoods(g, g.map(() => ({ x: 0, y: 0, z: 0 })), yes) };
  };
  let r = plan([{ hex: "h1", player: "me", res: "wool", n: 1, vertex: "v1" }]);
  ok(r.goods.length === 1 && r.goods[0].res === "wool", "planner: one outpost grant makes one matching good");
  r = plan([{ hex: "h1", player: "me", res: "ore", n: 2, vertex: "v1" }, { hex: "h2", player: "me", res: "ore", n: 1, vertex: "v2" }]);
  ok(r.goods.length === 3 && r.g[0].n === 2 && r.g[1].n === 1, "planner: a stronghold's n=2 makes two goods, a partial n=1 one; metadata keeps the paid n");
  r = plan([{ hex: "h1", player: "me", res: "grain", n: 1 }, { hex: "h2", player: "me", res: "grain", n: 1 }]);
  ok(r.g.length === 2 && new Set(r.goods.map((x) => x.id.split("|")[0])).size === 2, "planner: two paying hexes of one resource keep their own origins");
  r = plan([{ hex: "h1", player: "me", res: "clay", n: 1, vertex: "v1" }, { hex: "h1", player: "me", res: "clay", n: 1, vertex: "v1" }]);
  ok(r.g.length === 1 && r.g[0].n === 2 && r.goods.length === 2, "planner: grants sharing (hex, player, res) are summed");
  r = plan([]);
  ok(r.goods.length === 0 && P.planGroups({ hexes, vertices, players }, "me").length === 0, "planner: empty production, a short bank (no grants) and legacy absent lastProduction make nothing");
  r = plan([{ hex: "h1", player: "me", res: "wool", n: 1 }]);
  const o = P.originOf(st([]), r.g[0], 0.3, () => ({ x: 5, z: 5 }));
  ok(r.goods.length === 1 && Math.abs(o.x - 5.58) < 1e-9 && o.z === 5 && Math.abs(o.y - 0.5) < 1e-9, "planner: a grant with no corner still flies, from 0.58 along +x, 0.2 above the cap");
  r = plan([{ hex: "h1", player: "me", res: "wool", n: 1, vertex: "v9" }]);
  ok(r.g[0].vertex === undefined, "planner: a corner that does not touch the paying hex is not used");
  const oc = P.originOf(st([]), plan([{ hex: "h2", player: "me", res: "wool", n: 1, vertex: "v2" }]).g[0], 0, () => ({ x: 0, z: 0 }));
  ok(Math.abs(oc.z - 0.58) < 1e-9 && Math.abs(oc.x) < 1e-9 && 0.58 > 0.39, "planner: the origin sits 0.58 toward the paying corner, outside the token's 0.39 disc");
  r = plan([
    { hex: "nope", player: "me", res: "wool", n: 1 },
    { hex: "h1", player: "ghost", res: "wool", n: 1 },
    { hex: "h1", player: "me", res: "gold", n: 1 },
    { hex: "h1", player: "me", res: "wool", n: 1.5 },
    { hex: "h1", player: "me", res: "wool", n: 0 },
    { hex: "h1", player: "me", res: "wool", n: Infinity },
    { hex: "h2", player: "me", res: "ore", n: 1 },
  ]);
  ok(r.g.length === 1 && r.goods.length === 1 && r.goods[0].res === "ore", "planner: invalid grants are dropped one by one; the valid one still flies");
  r = plan([{ hex: "h1", player: "op", res: "wool", n: 2 }]);
  ok(r.g.length === 1 && !r.g[0].local && r.goods.length === 0, "planner: an opponent's grant gets no hand destination");
  r = plan([{ hex: "h1", player: "me", res: "wool", n: 1 }], "");
  ok(r.goods.length === 0, "planner: a watcher (no seat) gets no goods");
  const many = [];
  for (let i = 0; i < 20; i++) many.push({ hex: `h${(i % 3) + 1}`, player: i % 2 ? "op" : "me", res: ["timber", "clay", "wool", "grain", "ore"][i % 5], n: 2 });
  const bigHexes = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, terrain: "ore", pip: 6 }));
  const flood = Array.from({ length: 40 }, (_, i) => ({ hex: `x${i}`, player: i < 20 ? "op" : "me", res: "ore", n: 2 }));
  const fg = P.planGroups({ hexes: bigHexes, vertices: [], players, lastProduction: flood }, "me");
  const fgo = P.planGoods(fg, fg.map(() => ({ x: 0, y: 0, z: 0 })), yes);
  ok(fg.length === 24 && fg.slice(0, 20).every((g) => g.local), "planner: 40 groups cap at 24 records, local ones first");
  ok(fgo.length === 24 && fgo.slice(0, 20).every((g) => g.id.endsWith("|0")) && fgo.slice(20).every((g) => g.id.endsWith("|1")), "planner: 24 goods at most, every group's first good before any second");
  const again = P.planGoods(fg, fg.map(() => ({ x: 0, y: 0, z: 0 })), yes);
  ok(JSON.stringify(again) === JSON.stringify(fgo), "planner: omissions are deterministic");
  const latest = Math.max(...fgo.map((g) => g.delay)) + P.POP_MS + P.FLY_MS;
  ok(latest <= P.DONE_MS, `planner: the last good lands ${latest} ms after admission (bound ${P.DONE_MS} ms)`);
  const s = { x: 100, y: 300 }, e = { x: 40, y: 700 };
  const a0 = P.goodAt(0, s, e), aEnd = P.goodAt(P.POP_MS + P.FLY_MS - 1, s, e);
  ok(a0.x === 100 && a0.y === 300 && a0.size === 14, "planner: a good starts on its source at 14 px");
  ok(Math.hypot(aEnd.x - e.x, aEnd.y - e.y) < 0.5 && aEnd.size < 6.2, "planner: it ends on the card, shrunk to 6 px");
  ok(P.goodAt(-1, s, e) === null && P.goodAt(P.POP_MS + P.FLY_MS, s, e) === null, "planner: nothing before its stagger or after it lands");
  const { PROP, STRATA } = await import("../src/lib/scene/palette.ts");
  const want = {
    log: [PROP.wood, PROP.trunk], logEnd: [PROP.woodEnd, PROP.woodEnd], brick: [PROP.brick[1], STRATA.rock], fleece: [PROP.bleached, PROP.twine],
    stalk: [PROP.straw, PROP.twine], ear: [PROP.strawEnd, PROP.straw], band: [PROP.twine, STRATA.rock], ore: [PROP.peakHigh, PROP.iron],
  };
  ok(JSON.stringify(P.TONES) === JSON.stringify(want), "planner: every goods tone is the tile-prop colour it names in palette.ts");
  let peak = 0;
  for (let t = 0; t < 600; t += 5) peak = Math.max(peak, P.goodAt(t, s, e).size);
  ok(peak <= 18, `planner: the pop peaks at ${peak.toFixed(1)} px (cap 18)`);
}

// ---------- Part 2: the browser ----------
const STEP_MS = 20_000;
const PORT = Number(process.env.PAYOUT_PORT || process.env.VITE_PORT) || 8923;
const SHOTS = process.env.PAYOUT_SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: "switch", args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
// #3048: painting the board is most of a virtual frame's half second in CI, and only the contrast pictures and the queued GPU
// work below look at it. The rest of a page's life runs with its paint off: the board still builds, moves and runs each frame.
const paintBoard = (page, on) => page.evaluate((on) => { window.__paintBoard = on; }, on);

async function openTable({ width, height, dpr = 2, reduced = false, touch = false, insets, hold }) {
  let page;
  if (touch) {
    // A phone: touch input and the device's safe-area insets, applied as win-sheet-prove does. Closing the page closes its context.
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, hasTouch: true, isMobile: true, reducedMotion: reduced ? "reduce" : "no-preference" });
    page = await ctx.newPage();
    if (insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
    page.on("close", () => ctx.close().catch(() => {}));
  } else page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: reduced ? "reduce" : "no-preference" });
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    window.__plays = [];
    HTMLMediaElement.prototype.play = function () {
      window.__plays.push(this.src.split("/").pop());
      return Promise.resolve();
    };
  });
  // Playwright's clock from the first script, flowing in real time until the table is set (see the pause below).
  await page.clock.install();
  await page.clock.resume();
  if (hold) await page.route(hold.url, async (route) => { hold.asked = true; await hold.released; await route.continue(); });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByRole("button", { name: "Pass and play" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__emberisle?.getState().state, null, { timeout: STEP_MS });
  const roll = page.getByRole("button", { name: "Roll", exact: true });
  for (let i = 0; i < 40; i++) {
    const before = await page.evaluate(() => window.__emberisle.getState().state);
    if (before.phase !== "rollOff") break;
    await roll.focus({ timeout: STEP_MS });
    await page.keyboard.press("Enter");
    await page.waitForFunction((s) => window.__emberisle.getState().state.seq > s, before.seq, { timeout: STEP_MS });
  }
  await page.waitForFunction(() => window.__isle?.caps.size > 0, null, { timeout: STEP_MS });
  // A table built for the fixtures: the seat on turn has an outpost on a wool hex and a stronghold on an ore hex, both
  // showing 6, and outposts on a timber, a clay and a wheat hex showing 6; the next seat has an outpost on the wool hex too and
  // one alone on a grain hex showing 5. Every other token is 4.
  await page.evaluate(async () => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    const [me, op] = st.players;
    const land = st.hexes.filter((h) => h.pip && h.terrain !== "waste");
    // Hexes near the middle of the island, so every size shows them.
    land.sort((a, b) => Math.hypot(a.q ?? 0, a.r ?? 0) - Math.hypot(b.q ?? 0, b.r ?? 0));
    const used = new Set();
    const corner = (hex, owner, kind) => {
      // A corner that touches no other fixture hex, so each roll pays exactly the grants the fixture names.
      const v = st.vertices.find((v) => v.hexes.includes(hex.id) && !used.has(v.id));
      used.add(v.id);
      v.building = { playerId: owner.id, kind };
      return v.id;
    };
    for (const h of st.hexes) if (h.pip) h.pip = 4;
    // All five goods in one 6: wool, ore (a stronghold, so two), timber, clay and a wheat hex for the seat on turn. The six
    // fixture hexes share no corner, so every roll pays exactly the grants named here.
    const picked = [];
    const touch = (a, b) => st.vertices.some((v) => v.hexes.includes(a.id) && v.hexes.includes(b.id));
    for (const h of land) if (picked.length < 6 && picked.every((p) => !touch(p, h))) picked.push(h);
    if (picked.length < 6) throw new Error(`only ${picked.length} separate fixture hexes`);
    const [wool, ore, grain, timber, clay, wheat] = picked;
    timber.terrain = "timber"; timber.pip = 6;
    clay.terrain = "clay"; clay.pip = 6;
    wheat.terrain = "grain"; wheat.pip = 6;
    wool.terrain = "wool"; wool.pip = 6;
    ore.terrain = "ore"; ore.pip = 6;
    grain.terrain = "grain"; grain.pip = 5;
    for (const v of st.vertices) v.building = null;
    window.__fix = {
      wool: wool.id, ore: ore.id, grain: grain.id,
      vWool: corner(wool, me, "outpost"), vOre: corner(ore, me, "stronghold"), vOp: corner(wool, op, "outpost"), vGrain: corner(grain, op, "outpost"),
      vTimber: corner(timber, me, "outpost"), vClay: corner(clay, me, "outpost"), vWheat: corner(wheat, me, "outpost"),
    };
    // Corners that also touch another 6 or 5 hex would pay twice; the proof reads the real grants anyway.
    const waste = st.hexes.find((h) => !h.pip) ?? st.hexes.find((h) => h.pip === 4);
    st.robberHex = waste.id;
    for (const h of st.hexes) h.blocked = h.id === waste.id;
    for (const p of st.players) for (const r of Object.keys(p.resources)) p.resources[r] = 1;
    st.current = me.id;
    st.phase = "roll";
    st.dice = null;
    st.seq += 1;
    g.setState({ state: st, buildMode: "none", error: null });
    window.__queue = [];
    const real = crypto.getRandomValues.bind(crypto);
    crypto.getRandomValues = (buf) => (window.__queue.length ? ((buf[0] = window.__queue.shift()), buf) : real(buf));
    window.__board = await import("/src/lib/game/board.ts");
  });
  await page.waitForFunction(() => window.__isle?.lastSeq === window.__emberisle.getState().state.seq, null, { timeout: STEP_MS });
  if (!reduced) {
    await page.waitForFunction(() => !!window.__isle.flights, null, { timeout: STEP_MS });
    await page.evaluate(() => {
      const f = window.__isle.flights;
      window.__frames = [];
      window.__clock = null;
      const step = f.step.bind(f);
      // A frozen clock for the pictures and the exact end check; null runs on real time.
      f.step = (now, ...rest) => step(window.__clock ?? now, ...rest);
      const render = f.render.bind(f);
      f.render = (r) => {
        const t = performance.now();
        const goods = f.meshes.filter((m) => m.visible).map((m) => ({ id: m.userData.id, res: m.userData.res, x: m.position.x, y: -m.position.y, size: m.scale.x }));
        // The icons' centres in the same instant: the card's own gain lift runs on the page's animation clock, not this one.
        const cr = document.querySelector("canvas").getBoundingClientRect();
        const icons = Object.fromEntries(goods.map((g) => {
          const r = document.querySelector(`[data-testid="hand-dock"] [data-testid="resource-${g.res}"] .goods-icon`)?.getBoundingClientRect();
          return [g.res, r && { x: r.left + r.width / 2 - cr.left, y: r.top + r.height / 2 - cr.top }];
        }));
        window.__frames.push({ t, goods, icons });
        // The contrast measure draws the same frame once without the goods, to know exactly what lies behind them.
        if (!window.__noGoods) return render(r);
      };
    });
  }
  // #2573: what can end a batch mid-roll (a window or visual-viewport resize, a canvas size change, a font arriving), with
  // the page's time, so a canceled live roll says why and the live roll starts on a settled layout.
  await page.evaluate(() => {
    window.__layout = [];
    const c = document.querySelector("canvas");
    const log = (what) => window.__layout.push({ t: performance.now(), what: `${what} canvas ${c.clientWidth}x${c.clientHeight}` });
    addEventListener("resize", () => log("window resize"));
    visualViewport?.addEventListener("resize", () => log("viewport resize"));
    new ResizeObserver(() => log("canvas size")).observe(c);
    document.fonts.addEventListener("loadingdone", () => log("fonts loaded"));
    // The water probe's choice can change the pixel ratio, which resizes the renderer.
    const r = window.__isle.renderer;
    const setRatio = r.setPixelRatio.bind(r);
    r.setPixelRatio = (v) => (log(`pixel ratio ${v} (water ${window.__isle.waterPath})`), setRatio(v));
  });
  // #2573: a batch that ends early says who ended it (the renderer's resize, a session change, reduced motion...).
  if (!reduced) await page.evaluate(() => {
    const f = window.__isle.flights;
    const cancel = f.cancel.bind(f);
    f.cancel = (why) => {
      if (f.batch || f.live.length) window.__layout.push({ t: performance.now(), what: `cancel(${why ?? ""}) from ${new Error().stack.split("\n").slice(2, 6).map((l) => l.trim().replace(/^at /, "").replace(/\s*\(.*\/([^/]+)\)$/, " $1")).join(" < ")}` });
      return cancel(why);
    };
  });
  // The roll moment's life on screen, from the page's own DOM.
  await page.evaluate(() => {
    window.__moment = [];
    let up = false;
    const look = () => {
      const now = !!document.querySelector('[data-testid="roll-moment"]');
      if (now !== up) window.__moment.push({ up: (up = now), t: performance.now() });
      requestAnimationFrame(look);
    };
    look();
    new MutationObserver(() => {
      const now = !!document.querySelector('[data-testid="roll-moment"]');
      if (now !== up) window.__moment.push({ up: (up = now), t: performance.now() });
    }).observe(document.body, { childList: true, subtree: true });
  });
  // From here the page runs on Playwright's virtual clock: time moves only when the proof moves it, in 16 ms frames, so a
  // slow software-GL frame never eats into the 1500 ms wait or the 840 ms flight (the design's "virtual clocks").
  // #2266: a pauseAt target read from the running page clock lands in the past when the round trip is slow, so fix the wall
  // clock first (pauseHealthClock). Date still moves with each virtual frame afterwards, as it did after the old pauseAt.
  await pauseHealthClock(page);
  await paintBoard(page, false);
  return page;
}

// One 16 ms virtual frame. The renderer skips a moving frame while its last one is still on the GPU (gpuBehind). On CI's
// software GL a flushed frame need not finish while the page sits idle on a held clock: a0f8af2a drew no goods, and
// 0c2129cc's wait on the bare fence status never ended once reduced motion stopped the drawing. So each frame first forces
// the GPU work to finish, then asks the renderer's own fence check, yielding real time between asks, so the next virtual
// frame always draws after real GPU completion.
// #2076: Chrome's gl.finish() only flushes, so it did not wait at all, and GPU_WAIT_MS bounded the GPU's own time for one
// frame. Reduced-motion frames never wait for the GPU, so on a slow runner they fell more than 5 s behind. A one-pixel
// readPixels waits for every queued draw, however long the GPU takes; the bound then starts after it, and covers only
// how long WebGL takes to report a fence it has already passed.
const GPU_WAIT_MS = 5_000;
async function frame(page) {
  let until = 0;
  while (!(await page.evaluate(() => {
    const isle = window.__isle;
    const gl = isle?.renderer.getContext();
    if (!isle?.fence || gl.isContextLost()) return true;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return !isle.gpuBehind();
  }))) {
    until ||= Date.now() + GPU_WAIT_MS;
    if (Date.now() > until) throw new Error(`the GPU did not finish a frame in ${GPU_WAIT_MS} ms`);
    await new Promise((done) => setTimeout(done, 4));
  }
  await page.clock.runFor(16);
}

async function until(page, fn, arg = null, maxMs = 6000) {
  for (let t = 0; t <= maxMs; t += 16) {
    if (await page.evaluate(fn, arg)) return;
    await frame(page);
  }
  throw new Error(`timed out after ${maxMs} virtual ms: ${String(fn).slice(0, 120)}`);
}
async function wait(page, ms) {
  for (let t = 0; t < ms; t += 16) await frame(page);
}

// Pushes the pre-roll table and rolls `sum` for the seat on turn through dispatch.
async function roll(page, sum) {
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    st.phase = "roll";
    st.dice = null;
    st.seq += 1;
    g.setState({ state: st, error: null });
  });
  await until(page, () => window.__isle?.lastSeq === window.__emberisle.getState().state.seq, null);
  await until(page, () => !document.querySelector('[data-testid="roll-moment"]'), null);
  return page.evaluate((sum) => {
    if (window.__frames) window.__frames.length = 0;
    window.__moment.length = 0;
    window.__plays.length = 0;
    const g = window.__emberisle;
    const before = g.getState().state;
    const seat = before.current;
    const hand = (st) => ({ ...st.players.find((p) => p.id === seat).resources });
    const h0 = hand(before);
    const a = Math.max(1, sum - 6);
    window.__queue.push(a - 1, sum - a - 1);
    const t0 = performance.now();
    const res = g.getState().dispatch({ type: "roll" });
    const after = g.getState().state;
    return { ok: res.ok, t0, seat, h0, h1: hand(after), grants: after.lastProduction ?? [], dice: after.dice };
  }, sum);
}

const flightEnd = (page) => until(page, () => {
  const f = window.__isle.flights;
  return f.last && f.last.end !== "waiting" && f.last.end !== "flying";
}, null);

// Canvas-local centre of a hex projected through the camera drawn now.
const hexAt = (page, id) => page.evaluate((id) => {
  const isle = window.__isle;
  const st = window.__emberisle.getState().state;
  const h = st.hexes.find((x) => x.id === id);
  const w = window.__board.worldOfHex(h);
  const c = document.querySelector("canvas");
  const cam = isle.cam();
  const v = isle.caps.get(id) ? { x: w.x, y: 0.5, z: w.z } : w;
  const p = new (Object.getPrototypeOf(isle.camera.position).constructor)(v.x, v.y, v.z).project(cam);
  // One world unit in pixels at that hex, along the screen's x.
  const q = new (Object.getPrototypeOf(isle.camera.position).constructor)(v.x + 1, v.y, v.z).project(cam);
  return { x: ((p.x + 1) / 2) * c.clientWidth, y: ((1 - p.y) / 2) * c.clientHeight, unit: Math.hypot((q.x - p.x) / 2 * c.clientWidth, (q.y - p.y) / 2 * c.clientHeight) };
}, id);

const expectGoods = (r) => {
  const mine = new Map();
  for (const g of r.grants) if (g.player === r.seat) mine.set(`${g.hex}|${g.res}`, (mine.get(`${g.hex}|${g.res}`) ?? 0) + g.n);
  return [...mine].reduce((n, [, k]) => n + Math.min(2, k), 0);
};

// One live roll at a size: start, wait, travel, land and counts.
async function liveRoll(page, label) {
  // #2573: a settled layout first: the fonts are in, the water probe has chosen, and 30 frames pass with no resize, canvas
  // size change, pixel-ratio change or font load.
  await page.evaluate(() => document.fonts.ready);
  await until(page, () => !window.__isle.probe, null, 20_000);
  for (let quiet = 0, seen = -1; quiet < 30; ) {
    const n = await page.evaluate(() => window.__layout.length);
    quiet = n === seen ? quiet + 1 : 0;
    seen = n;
    await frame(page);
  }
  const r = await roll(page, 6);
  ok(r.ok, `${label}: the roll is accepted (dice ${r.dice})`);
  await flightEnd(page);
  const out = await page.evaluate(() => ({ frames: window.__frames, moment: window.__moment, last: window.__isle.flights.last, admitted: window.__isle.flights.last && window.__frames.find((f) => f.goods.length)?.t, layout: window.__layout }));
  const during = out.layout.filter((x) => x.t >= r.t0).map((x) => `${x.what} +${Math.round(x.t - r.t0)}`);
  if (out.last.end !== "landed") console.log(`  ${label}: layout events since the roll: ${during.join("; ") || "none"}`);
  console.log(`  ${label}: moment ${out.moment.map((m) => `${m.up ? "up" : "down"} +${Math.round(m.t - r.t0)}`).join(", ")}; frames ${out.frames.length}`);
  const want = expectGoods(r);
  const wantCounts = { ...r.h0 };
  for (const g of r.grants) if (g.player === r.seat) wantCounts[g.res] += g.n;
  const ids = new Set(out.frames.flatMap((f) => f.goods.map((g) => g.id)));
  ok(out.last.end === "landed" && out.last.goods.length === want && ids.size === want, `${label}: ${want} goods for the seat's grants (${r.grants.filter((g) => g.player === r.seat).map((g) => `${g.res}x${g.n}`).join(", ")}); flew ${ids.size}, ended "${out.last.end}"`);
  const counts = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-testid="hand-dock"] .goods-card')].map((el) => [el.dataset.testid.slice(9), Number(el.querySelector('[data-testid="hand-count"]').textContent)])));
  ok(JSON.stringify(counts) === JSON.stringify(wantCounts) && JSON.stringify(r.h1) === JSON.stringify(wantCounts), `${label}: hand counts after landing ${JSON.stringify(counts)} equal before + grants`);
  const release = out.moment.find((m) => !m.up)?.t;
  const seenUp = out.moment.some((m) => m.up);
  const firstT = out.frames.find((f) => f.goods.length)?.t;
  const lastT = [...out.frames].reverse().find((f) => f.goods.length)?.t;
  ok(seenUp && release !== undefined && firstT >= release - 20, `${label}: goods wait for the roll moment (up ${seenUp}, released +${Math.round(release - r.t0)} ms, first good +${Math.round(firstT - r.t0)} ms)`);
  ok(lastT - release <= 840 + 120, `${label}: the last good shows +${Math.round(lastT - release)} ms after release (840 ms bound plus a frame of discovery)`);
  // Where each good was first seen: near its paying hex (it starts 0.58 out and pops 10 px up).
  let startOk = true, startMsg = [];
  for (const g of out.last.goods) {
    const first = out.frames.find((f) => f.goods.some((x) => x.id === g.id))?.goods.find((x) => x.id === g.id);
    const hex = await hexAt(page, g.id.split("|")[0]);
    const d = first ? Math.hypot(first.x - hex.x, first.y - hex.y) : Infinity;
    // The pop has run at most one frame; allow the 0.58 offset, a cap's height and the pop.
    const lim = hex.unit * 0.9 + 40;
    startMsg.push(`${g.res} ${Math.round(d)}/${Math.round(lim)} px`);
    if (!(d <= lim)) startOk = false;
  }
  ok(startOk, `${label}: each good is first seen at its paying hex (${startMsg.join(", ")})`);
  const gl = out.frames.filter((f) => f.goods.length);
  ok(gl.length >= 2, `${label}: ${gl.length} frames drew goods`);
  return { r, out };
}

// The exact ends, on a frozen clock: at the start of travel a good sits on its projected source; just before it is gone it
// sits on its icon. Also takes the mid-flight and landed pictures.
async function frozenRoll(page, label, shotName) {
  await roll(page, 6);
  await until(page, () => window.__isle.flights.active, null);
  const admitted = await page.evaluate(() => window.__isle.flights.admitted);
  const goods = await page.evaluate(() => window.__isle.flights.last.goods);
  const at = async (t) => {
    await page.evaluate((t) => {
      window.__clock = t;
      window.__frames.length = 0;
      window.__isle.wake();
    }, t);
    await until(page, () => window.__frames.length >= 2, null);
    return page.evaluate(() => window.__frames.at(-1).goods);
  };
  // Contrast (measured, reported, not a gate: the goods are decoration and the +N carries the number). At three moments each
  // good's pixels are found by drawing the frozen frame with and without the goods; each is compared, as WCAG relative
  // luminance, with exactly what lies behind it: its mean, and its lit and shaded faces (brightest and darkest fifth).
  if (shotName) {
    await paintBoard(page, true);
    const rows = {};
    for (const dt of [150, 330, 470]) {
      const shown = await at(admitted + dt);
      const withB = (await page.screenshot()).toString("base64");
      await page.evaluate(() => { window.__noGoods = true; window.__frames.length = 0; window.__isle.wake(); });
      await until(page, () => window.__frames.length >= 2, null);
      const withoutB = (await page.screenshot()).toString("base64");
      await page.evaluate(() => { window.__noGoods = false; });
      const res = await page.evaluate(async ({ withB, withoutB, shown }) => {
        const load = async (b) => {
          const im = new Image();
          im.src = `data:image/png;base64,${b}`;
          await im.decode();
          const c = document.createElement("canvas");
          c.width = im.width;
          c.height = im.height;
          const x = c.getContext("2d");
          x.drawImage(im, 0, 0);
          return x.getImageData(0, 0, c.width, c.height);
        };
        const [A, B] = [await load(withB), await load(withoutB)];
        const dpr = A.width / innerWidth;
        const cr = document.querySelector("canvas").getBoundingClientRect();
        const lin = (v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        const lum = (d, i) => 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
        const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        return shown.map((g) => {
          const cx = (g.x + cr.left) * dpr, cy = (g.y + cr.top) * dpr, rad = g.size * 0.9 * dpr;
          const good = [], back = [];
          for (let y = Math.floor(cy - rad); y <= cy + rad; y++) for (let x = Math.floor(cx - rad); x <= cx + rad; x++) {
            if (x < 0 || y < 0 || x >= A.width || y >= A.height) continue;
            const i = (y * A.width + x) * 4;
            if (Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]) < 24) continue;
            good.push(lum(A.data, i));
            back.push(lum(B.data, i));
          }
          if (good.length < 8) return { res: g.res, n: good.length };
          const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;
          const sorted = [...good].sort((a, b) => a - b);
          const k = Math.max(1, Math.floor(sorted.length / 5));
          const bg = mean(back);
          const [m, lo, hi] = [mean(good), mean(sorted.slice(0, k)), mean(sorted.slice(-k))];
          return { res: g.res, n: good.length, mean: ratio(m, bg), best: Math.max(ratio(lo, bg), ratio(hi, bg)), faces: ratio(lo, hi) };
        });
      }, { withB, withoutB, shown });
      for (const r of res) if (r.mean) (rows[r.res] ??= []).push(r);
    }
    for (const [res, list] of Object.entries(rows)) {
      const f = (k) => `${Math.min(...list.map((r) => r[k])).toFixed(2)}-${Math.max(...list.map((r) => r[k])).toFixed(2)}`;
      console.log(`  ${label} contrast ${res}: mean vs behind ${f("mean")}, best face vs behind ${f("best")}, lit vs shaded face ${f("faces")} (${list.length} samples)`);
    }
  }
  if (SHOTS && shotName) {
    await at(admitted + 470);
    await page.screenshot({ path: `${SHOTS}/${shotName}-mid-flight.png` });
  }
  // With SHOTS the landed picture below still needs the board.
  if (!SHOTS) await paintBoard(page, false);
  let endOk = true, msgs = [];
  // In order of departure: freezing past a good's 600 ms ends it for good, as on a real clock.
  for (const g of [...goods].sort((a, b) => a.delay - b.delay)) {
    const shown = (await at(admitted + g.delay + 599)).find((x) => x.id === g.id);
    const icon = await page.evaluate((res) => window.__frames.at(-1).icons[res], g.res);
    const d = shown ? Math.hypot(shown.x - icon.x, shown.y - icon.y) : Infinity;
    msgs.push(`${g.res} ${d.toFixed(1)} px`);
    if (!(d < 1.5) || !(shown.size <= 6.2)) endOk = false;
  }
  ok(endOk, `${label}: each good ends on its resource icon's centre at 6 px (${msgs.join(", ")})`);
  await page.evaluate(() => (window.__clock = null));
  await flightEnd(page);
  if (SHOTS && shotName) {
    await wait(page, 150);
    await page.screenshot({ path: `${SHOTS}/${shotName}-landed.png` });
  }
}

try {
  // PAYOUT_ONLY=390 runs one size (for mutation runs); the sizes part runs all three. 440x956@3 and 956x440@2 were dropped
  // for CI time: 390x844@2 already proves the portrait hand dock and 844x390@2 the landscape one, and 1280x720@1 with the
  // two @2 sizes proves the device-pixel scaling.
  const only = process.env.PAYOUT_ONLY;
  const sizes = [
    { width: 1280, height: 720, dpr: 1 },
    { width: 390, height: 844, dpr: 2, shot: "390x844" },
    { width: 844, height: 390, dpr: 2, shot: "844x390" },
  ];
  // #2573: the Duo's inner and outer screens, the SE-class sideways phone and the 320x568 phone, as hud-safe-area-prove
  // has them. Only --sizes plays these.
  const more = [
    { width: 890, height: 626, dpr: 2, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 }, shot: "890x626" },
    { width: 626, height: 890, dpr: 2, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 }, shot: "626x890" },
    { width: 678, height: 466, dpr: 2, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 }, shot: "678x466" },
    { width: 466, height: 678, dpr: 2, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 }, shot: "466x678" },
    { width: 320, height: 568, dpr: 2, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 }, shot: "320x568" },
    { width: 568, height: 320, dpr: 2, touch: true, insets: { top: 0, right: 44, bottom: 0, left: 44 }, shot: "568x320" },
  ];
  const named = (x) => `${x.width}x${x.height}`;
  if (SIZES_ARG) {
    const unknown = SIZES_ARG.filter((n) => ![...sizes, ...more].some((x) => named(x) === n));
    if (unknown.length) throw new Error(`unknown --sizes ${unknown.join(", ")}; one of ${[...sizes, ...more].map(named).join(", ")}`);
  }
  const playing = SIZES_ARG ? [...sizes, ...more].filter((x) => SIZES_ARG.includes(named(x))) : sizes;
  for (const size of PARTS.includes("sizes") ? playing.filter((x) => !only || String(x.width) === only) : []) {
    const label = `${size.width}x${size.height}@${size.dpr}`;
    const page = await openTable(size);
    await liveRoll(page, label);
    await frozenRoll(page, label, size.shot);
    await page.close();
  }

  // ---- 390x844: parity, the negatives and the lifecycle, one page per part ----
  const L = "390x844";
  if (PARTS.includes("cancel")) {
    const page = await openTable({ width: 390, height: 844, dpr: 2 });
    // Effect on and off: the same table and dice give the same state, the same sound calls and the same roll-moment timing.
    const snap = async () => page.evaluate(() => window.__emberisle.getState().state);
    const base = await snap();
    const run = async (on) => {
      await page.evaluate((base) => window.__emberisle.setState({ state: structuredClone(base) }), base);
      await page.evaluate((on) => {
        const f = window.__isle.flights;
        f.__plan ??= f.plan;
        f.plan = on ? f.__plan : () => {};
      }, on);
      const r = await roll(page, 6);
      await until(page, () => window.__moment.some((m) => !m.up), null);
      await wait(page, 1200);
      const s = await snap();
      return page.evaluate(({ r, s }) => ({ state: JSON.stringify({ ...s, seq: 0 }), plays: window.__plays.join(","), moment: window.__moment.find((m) => !m.up).t - r.t0, drew: window.__frames.some((f) => f.goods.length) }), { r, s });
    };
    // #2080: sound.ts starts queued clips 150 ms apart, at most 8 waiting. Clicks asked for while the table was set up can
    // still wait there: pauseAt's jump starts only one of them, and nothing moves the clock again before the first roll. On
    // a slow runner they played inside the effect-on window and pushed its own dice sound back. Play out any backlog first,
    // in whole 16 ms frames to keep the frame grid. The effect-off run needs no drain: the on run ends 1200 ms after its
    // roll moment, long after its own queue is empty.
    await page.clock.runFor(Math.ceil((8 * 150 + 100) / 16) * 16);
    const on = await run(true);
    const off = await run(false);
    ok(on.drew && !off.drew, `${L}: the effect draws only when on (on ${on.drew}, off ${off.drew})`);
    ok(on.state === off.state, `${L}: game state is identical with the effect on and off`);
    ok(on.plays === off.plays, `${L}: sound calls are identical (${on.plays || "none"})`);
    ok(/^drop_001\.wav(,|$)/.test(on.plays) && /^drop_001\.wav(,|$)/.test(off.plays), `${L}: each run's sounds start with its own roll's dice sound, nothing left from setup (on ${on.plays || "none"}; off ${off.plays || "none"})`);
    ok(Math.abs(on.moment - off.moment) <= 32 && on.moment >= 900 && off.moment >= 900, `${L}: dice timing is unchanged: the roll moment holds ${Math.round(on.moment)} ms on, ${Math.round(off.moment)} ms off (virtual clock, 16 ms frames)`);
    await page.evaluate((base) => {
      window.__emberisle.setState({ state: structuredClone(base) });
      const f = window.__isle.flights;
      f.plan = f.__plan;
    }, base);

    // An opponent's payout (5 pays only the next seat's grain hex): flashes as before, no goods.
    {
      const r = await roll(page, 5);
      await wait(page, 1800);
      const out = await page.evaluate(() => ({ last: window.__isle.flights.last, drew: window.__frames.some((f) => f.goods.length) }));
      const theirs = r.grants.filter((g) => g.player !== r.seat).length;
      const mine = r.grants.filter((g) => g.player === r.seat).length;
      ok(theirs > 0 && mine === 0 && !out.drew && out.last.goods.length === 0, `${L}: an opponent's payout (${theirs} grants) makes no goods and no hand destination (mine ${mine}, drew ${out.drew}, goods ${out.last?.goods.length}, ended "${out.last?.end}")`);
    }
    // A hotseat handover before the moment releases cancels the batch: the next seat's hand never receives it.
    {
      await roll(page, 6);
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.current = st.players[1].id;
        st.phase = "roll";
        st.dice = null;
        st.seq += 1;
        g.setState({ state: st });
      });
      await wait(page, 2000);
      const out = await page.evaluate(() => ({ last: window.__isle.flights.last, drew: window.__frames.some((f) => f.goods.length) }));
      ok(!out.drew && out.last.end !== "landed", `${L}: a hotseat handover cancels the waiting batch (ended "${out.last.end}")`);
      await page.evaluate((base) => window.__emberisle.setState({ state: structuredClone(base) }), base);
    }
    // A hidden page cancels and keeps no replay debt.
    {
      await roll(page, 6);
      await page.evaluate(() => {
        Object.defineProperty(document, "hidden", { value: true, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
        Object.defineProperty(document, "hidden", { value: false, configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await wait(page, 2000);
      const out = await page.evaluate(() => ({ last: window.__isle.flights.last, drew: window.__frames.some((f) => f.goods.length) }));
      ok(!out.drew && out.last.end === "hidden", `${L}: a hidden page cancels the batch; visible again, nothing replays (ended "${out.last.end}")`);
    }
    await page.close();
  }
  // #3235: the coin, from real pixels. Each good is read once, at the first of four moments when no later coin (they lie on
  // top) and no control covers it: a
  // white face all round the good, its rim in the tray's colour for that good, and a good at least 3:1 darker than the face.
  if (PARTS.includes("coin")) {
    for (const size of [{ width: 390, height: 844, dpr: 2 }, { width: 844, height: 390, dpr: 2 }]) {
      const label = `${size.width}x${size.height}`;
      const page = await openTable(size);
      await paintBoard(page, true);
      await wait(page, 500);
      await roll(page, 6);
      await until(page, () => window.__isle.flights.active, null);
      const admitted = await page.evaluate(() => window.__isle.flights.admitted);
      const read = new Map();
      for (const dt of [60, 200, 260, 330]) {
        await page.evaluate((t) => {
          window.__clock = t;
          window.__frames.length = 0;
          window.__isle.wake();
        }, admitted + dt);
        await until(page, () => window.__frames.length >= 2, null);
        const shot = (await page.screenshot()).toString("base64");
        const seen = await page.evaluate(async (shot) => {
          const im = new Image();
          im.src = `data:image/png;base64,${shot}`;
          await im.decode();
          const c = document.createElement("canvas");
          c.width = im.width;
          c.height = im.height;
          const x = c.getContext("2d");
          x.drawImage(im, 0, 0);
          const dpr = im.width / innerWidth;
          const canvas = document.querySelector("canvas");
          const cr = canvas.getBoundingClientRect();
          const px = (gx, gy) => [...x.getImageData(Math.round((gx + cr.left) * dpr), Math.round((gy + cr.top) * dpr), 1, 1).data].slice(0, 3);
          const lin = (v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
          const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
          const near = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i]))) <= 24;
          const ring = (g, k, n = 24) => Array.from({ length: n }, (_, i) => px(g.x + Math.cos((i / n) * 2 * Math.PI) * g.size * k, g.y + Math.sin((i / n) * 2 * Math.PI) * g.size * k));
          const goods = window.__frames.at(-1).goods;
          return goods
            .filter((g, i) => goods.every((o, j) => j <= i || Math.hypot(o.x - g.x, o.y - g.y) > g.size + o.size))
            .filter((g) => [0, 1, 2, 3].every((k) => document.elementFromPoint(g.x + cr.left + [1, -1, 0, 0][k] * g.size, g.y + cr.top + [0, 0, 1, -1][k] * g.size) === canvas))
            .map((g) => {
              const hex = getComputedStyle(document.documentElement).getPropertyValue(`--${g.res}`).trim();
              const rim = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
              const inside = [];
              for (let dy = -0.45; dy <= 0.45; dy += 0.05) for (let dx = -0.45; dx <= 0.45; dx += 0.05) inside.push(lum(px(g.x + dx * g.size, g.y + dy * g.size)));
              inside.sort((a, b) => a - b);
              const dark = inside.slice(0, Math.floor(inside.length / 10)).reduce((a, b) => a + b, 0) / Math.floor(inside.length / 10);
              return { id: g.id, res: g.res, face: ring(g, 0.72).filter((p) => lum(p) > 0.85).length, rim: ring(g, 0.88).filter((p) => near(p, rim)).length, good: 1.05 / (dark + 0.05) };
            });
        }, shot);
        for (const s of seen) if (!read.has(s.res)) read.set(s.res, { ...s, dt });
      }
      ok(read.size === 5, `${label}: all five goods read in flight (${[...read.keys()].join(", ")})`);
      for (const s of read.values()) {
        ok(s.face >= 20, `${label} ${s.res}: a white face round the good (${s.face} of 24 points, +${s.dt} ms)`);
        ok(s.rim >= 20, `${label} ${s.res}: a rim in the tray's ${s.res} colour (${s.rim} of 24 points)`);
        ok(s.good >= 3, `${label} ${s.res}: the good is ${s.good.toFixed(1)}:1 on its coin (3:1 needed)`);
      }
      await page.evaluate(() => (window.__clock = null));
      await page.close();
    }
  }
  if (PARTS.includes("life")) {
    // #2886: the soft-shadow chunk lands late, with a live roll's goods waiting. It only adds a pass, so they still land.
    {
      let release;
      const hold = { url: /\/ssao-attach\.ts/, asked: false, released: new Promise((done) => (release = done)) };
      const late = await openTable({ width: 390, height: 844, dpr: 2, hold });
      const held = await late.evaluate(() => !window.__isle.ssao);
      await roll(late, 6);
      const before = await late.evaluate(() => window.__isle.flights.last.end);
      ok(hold.asked && held && before === "waiting", `${L}: the soft-shadow chunk is held while a live roll's goods wait (asked ${hold.asked}, no pass ${held}, batch "${before}")`);
      release();
      // Real time only: the virtual clock stands still, so the goods are still waiting when the pass attaches.
      for (const stop = Date.now() + STEP_MS; !(await late.evaluate(() => !!window.__isle.ssao)); ) {
        if (Date.now() > stop) throw new Error("the soft-shadow pass never attached");
        await new Promise((done) => setTimeout(done, 20));
      }
      const at = await late.evaluate(() => {
        const c = document.querySelector("canvas");
        const { ssao, flights } = window.__isle;
        return { end: flights.last.end, pass: `${ssao.width}x${ssao.height}`, canvas: `${c.clientWidth}x${c.clientHeight}` };
      });
      ok(at.end === "waiting", `${L}: attaching the pass keeps the waiting batch (batch "${at.end}")`);
      ok(at.pass === at.canvas, `${L}: the late pass takes the canvas's CSS size (pass ${at.pass}, canvas ${at.canvas})`);
      await flightEnd(late);
      const out = await late.evaluate(() => ({ end: window.__isle.flights.last.end, drew: window.__frames.some((f) => f.goods.length) }));
      ok(out.end === "landed" && out.drew, `${L}: the goods still fly and land (ended "${out.end}", drew ${out.drew})`);
      await late.close();
    }
    const page = await openTable({ width: 390, height: 844, dpr: 2 });
    // A resize mid-flight cancels the whole batch.
    {
      await roll(page, 6);
      await until(page, () => window.__frames.some((f) => f.goods.length), null);
      await page.setViewportSize({ width: 400, height: 844 });
      await wait(page, 300);
      const mark = await page.evaluate(() => window.__frames.length);
      await wait(page, 900);
      const out = await page.evaluate((i) => ({ last: window.__isle.flights.last, after: window.__frames.slice(i).some((f) => f.goods.length) }), mark);
      ok(out.last.end === "canceled" && !out.after, `${L}: a resize mid-flight cancels the batch; no good draws after (ended "${out.last.end}")`);
      await page.setViewportSize({ width: 390, height: 844 });
      await wait(page, 500);
    }
    // Reduced motion switched on during travel: everything in the air ends at once; switching back replays nothing.
    {
      await roll(page, 6);
      await until(page, () => window.__frames.some((f) => f.goods.length), null);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await wait(page, 400);
      const mark = await page.evaluate(() => window.__frames.length);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await wait(page, 1200);
      const out = await page.evaluate((mark) => ({ last: window.__isle.flights.last, after: window.__frames.slice(mark).some((f) => f.goods.length) }), mark);
      ok(out.last.end === "canceled" && !out.after, `${L}: reduced motion during travel cancels it; turning it off replays nothing (ended "${out.last.end}")`);
    }
    // Back-to-back rolls: one batch, the newer one replaces the older.
    {
      await roll(page, 6);
      const first = await page.evaluate(() => window.__isle.flights.last);
      await page.evaluate(() => { window.__first = window.__isle.flights.last; }); // the batch itself, to read how it ends
      await roll(page, 6);
      await flightEnd(page);
      const out = await page.evaluate(() => ({ last: window.__isle.flights.last, ids: new Set(window.__frames.flatMap((f) => f.goods.map((g) => g.id))).size }));
      ok(first !== out.last && out.last.end === "landed" && out.ids <= 24, `${L}: a newer roll replaces the waiting batch; one batch lands (${out.ids} goods)`);
      const ended = await page.evaluate(() => window.__first.end);
      ok(first.end === "waiting" && ended === "replaced" && out.last.key !== first.key, `${L}: the first batch still waited, the newer roll ended it, and the one that lands is the newer roll's (${first.key} "${first.end}", then "${ended}"; ${out.last.key} "${out.last.end}")`);
    }
    // A repeated snapshot (same rolls) and a jump of several rolls make no batch.
    {
      const before = await page.evaluate(() => window.__isle.flights.last);
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.seq += 1;
        g.setState({ state: st });
        const st2 = structuredClone(st);
        st2.rolls = (st2.rolls ?? 0) + 3;
        st2.seq += 1;
        g.setState({ state: st2 });
      });
      await wait(page, 1500);
      const after = await page.evaluate(() => window.__isle.flights.last);
      ok(JSON.stringify(before) === JSON.stringify(after), `${L}: a repeated snapshot and a three-roll jump capture nothing`);
    }
    // Bounds and disposal: 24 pooled meshes, five shared geometries and materials, all released once on dispose.
    {
      const out = await page.evaluate(() => {
        const f = window.__isle.flights;
        const before = { meshes: f.meshes.length, geos: f.geos.size, mats: f.mats.size, geoIds: new Set(f.meshes.map((m) => m.geometry.uuid)).size };
        let disposed = 0;
        for (const g of f.geos.values()) g.addEventListener("dispose", () => disposed++);
        for (const m of f.mats.values()) m.addEventListener("dispose", () => disposed++);
        window.__isle.dispose();
        return { ...before, disposed, after: f.geos.size + f.mats.size, flights: window.__isle.flights };
      });
      ok(out.meshes === 24 && out.geos === 5 && out.mats === 5 && out.disposed === 10 && out.after === 0 && out.flights === null, `${L}: ${out.meshes} meshes, ${out.geos} geometries and ${out.mats} materials; dispose released ${out.disposed} once`);
    }
    await page.close();

    // A page that starts with reduced motion: the flights chunk never loads and nothing draws; the gains still show in full.
    {
      const rm = await openTable({ width: 390, height: 844, dpr: 2, reduced: true });
      const r = await roll(rm, 6);
      await wait(rm, 1600);
      const out = await rm.evaluate(() => ({ flights: !!window.__isle.flights, flash: document.querySelectorAll('[data-testid="resource-flash"]').length }));
      const chunk = await rm.evaluate(() => performance.getEntriesByType("resource").some((e) => /payout-flight/.test(e.name)));
      const mine = r.grants.filter((g) => g.player === r.seat).length;
      ok(!out.flights && !chunk && mine > 0 && out.flash > 0, `${L} reduced motion: no flights (chunk loaded ${chunk}), ${mine} grants still show their +N on the hand (${out.flash})`);
      // #2076: a frame whose GPU work outlasts the fence wait. Reduced-motion frames never wait for the GPU, so a slow
      // software GPU can fall seconds behind, and in Chrome gl.finish() only flushes. One render's GPU time sizes a queue of
      // about 12 s, the frame fence goes behind it, and the next virtual frame must still complete, slower than GPU_WAIT_MS.
      await paintBoard(rm, true);
      const drain = () => rm.evaluate(() => {
        const gl = window.__isle.renderer.getContext();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
        return window.__isle.gpuBehind();
      });
      await drain();
      let t;
      const queue = (n) => rm.evaluate((n) => {
        // Off screen, so no canvas commit holds the page's main thread until the GPU catches up.
        const isle = window.__isle;
        isle.renderer.setRenderTarget(isle.composer.renderTarget1);
        for (let i = 0; i < n; i++) isle.renderer.render(isle.scene, isle.camera);
        isle.renderer.setRenderTarget(null);
      }, n);
      // The first painted render after the unpainted ones is slower than the rest, so time the second.
      await queue(1);
      await drain();
      t = Date.now();
      await queue(1);
      await drain();
      const per = Math.max(1, Date.now() - t);
      const n = Math.min(400, Math.ceil(12000 / per));
      await queue(n);
      await rm.evaluate(() => window.__isle.fenceFrame());
      t = Date.now();
      let stuck = null;
      await frame(rm).catch((e) => (stuck = String(e?.message ?? e)));
      const took = Date.now() - t;
      ok(!stuck && took > GPU_WAIT_MS, `${L} reduced motion: a frame behind ${n} queued renders (${per} ms each) completes in ${took} ms${stuck ? `: ${stuck}` : ""}`);
      await rm.close();
    }
  }
  ok(errors.length === 0, `no page errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
} catch (e) {
  console.error(e);
  fails.push(String(e?.message ?? e));
} finally {
  await browser.close();
  await vite.close();
}

if (fails.length) {
  console.log(`\npayout-flight-prove (${PARTS.join(", ")}): ${fails.length} FAILED`);
  process.exit(1);
}
console.log(`\npayout-flight-prove (${PARTS.join(", ")}): all passed`);
