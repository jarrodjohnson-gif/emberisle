// #3386: the marks on the legal spots are built again only when something they are drawn from changed. The board is told of
// every store change, so before this a chat line or a typed letter threw the marks and their shaders away and built the same
// ones again.
//   1. With a path armed, chat lines, typed letters and a banner build nothing and link no shader, and the marks stay the
//      same objects, still tappable; a picked path lights up and goes out on them.
//   2. A hotseat game is played by the bots' choices with every build armed in turn. After each step the marks on the board
//      are the ones a build from nothing gives, in the same places, colours, glow and tap targets.
//   3. The same spots are built again for another seat's colour, for a home that now stands on one, and for a new island.
// Run: npm run keep-marks-prove
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8748;
let checks = 0;
let failures = 0;
function check(ok, label, data) {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : ` ${JSON.stringify(data)}`}`);
}

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-water", "simple");
    window.__links = 0;
    const link = WebGL2RenderingContext.prototype.linkProgram;
    WebGL2RenderingContext.prototype.linkProgram = function (program) {
      window.__links++;
      return link.call(this, program);
    };
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__isle?.renders > 0 && window.__emberisle);
  await page.evaluate(() => {
    const g = window.__emberisle;
    g.setState({ seatCount: 4 });
    g.getState().startHotseat(4);
  });
  await page.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state);

  const walk = await page.evaluate(async () => {
    const { chooseBotAction } = await import("/src/lib/game/ai.ts");
    const { applyAction, legalRoads } = await import("/src/lib/game/rules.ts");
    const { holder } = await import("/src/lib/game/store.ts");
    const isle = window.__isle;
    const game = window.__emberisle;
    let builds = 0;
    const build = isle.buildMarks;
    isle.buildMarks = function (...args) {
      builds++;
      return build.apply(this, args);
    };
    window.__builds = () => builds;
    const num = (n) => Math.round(n * 1e4) / 1e4;
    // All that is drawn or tapped of the marks. The pulse is stopped, so the glow is the one the build and the pick set.
    window.__marks = () => {
      const one = (o) => ({
        ...o.userData, outlines: !!o.userData.outlines, seen: o.visible, order: o.renderOrder,
        at: o.position.toArray().map(num), turn: [o.rotation.x, o.rotation.y, o.rotation.z].map(num), size: Object.values(o.geometry.parameters ?? {}).map(Number).map(num),
        color: o.material.color.getHex(), emissive: o.material.emissive?.getHex(), glow: o.material.emissiveIntensity, depth: o.material.depthTest,
        slots: o.instanceMatrix && [...o.instanceMatrix.array].map(num),
      });
      return JSON.stringify({ marks: isle.marks.children.map(one), taps: isle.pickables.map((o) => `${o.userData.kind}:${o.userData.id}`), legal: [...isle.legalIds] });
    };
    isle.pulseMarks = () => {};
    // The marks as they stand, against the same ones built from nothing.
    window.__fresh = () => {
      const kept = window.__marks();
      build.call(isle, isle.lastState, isle.lastHi, isle.lastInteractive);
      return kept === window.__marks();
    };
    // The seat to act has the device, so no "Pass to" cover (#3262) holds its spots back.
    const show = (state, buildMode) => game.setState({ state, seen: holder(state), buildMode, roadPicks: [], banner: null, offer: null });
    let state = game.getState().state;
    const wrong = [];
    const kinds = {};
    let steps = 0;
    for (let i = 0; i < 260 && state.phase !== "over"; i++) {
      const armed = state.phase === "main" ? ["none", "path", "outpost", "stronghold", "knight", "roadCard"] : ["none"];
      // The first main phase with paths to choose from is kept for the next part.
      if (state.phase === "main" && !window.__main && legalRoads(state, state.current, false).length > 2) window.__main = state;
      for (const mode of armed) {
        show(state, mode);
        steps++;
        for (const m of isle.marks.children) kinds[m.userData.kind] = (kinds[m.userData.kind] ?? 0) + 1;
        if (!window.__fresh()) wrong.push(`${i} ${state.phase} ${mode}`);
      }
      const actor = state.phase === "discard" ? Object.keys(state.discardNeeded).find((p) => state.discardNeeded[p] > 0) : state.current;
      const next = applyAction(state, actor, chooseBotAction(state, actor) ?? { type: "endTurn" });
      if (next.error) throw new Error(next.error);
      state = next.state;
    }
    return { steps, wrong, kinds };
  });
  check(walk.steps > 400 && ["vertex", "edge", "hex", "vertex-outlines", "vertex-discs", "home-halo-outlines", "edge-outlines"].every((k) => walk.kinds[k]), "a game shows every kind of mark", { steps: walk.steps, ...walk.kinds });
  check(walk.wrong.length === 0, "after every step the marks are the ones a fresh build gives", walk.wrong.slice(0, 5));

  const armed = await page.evaluate(async () => {
    const game = window.__emberisle;
    const isle = window.__isle;
    // With goods for a path in hand, so the page leaves it armed.
    const start = structuredClone(window.__main);
    Object.assign(start.players.find((p) => p.id === start.current).resources, { timber: 4, clay: 4 });
    game.setState({ state: start, buildMode: "none", banner: null });
    const frames = async (n) => { const from = isle.renders; isle.wake(); while (isle.renders < from + n) { isle.wake(); await new Promise(requestAnimationFrame); } };
    // The turn bar disarms on a new turn, so a path is armed once it has drawn this one.
    await frames(3);
    game.getState().setBuildMode("path");
    // The island's own scenes link theirs as they arrive: count once a second has passed with none.
    for (let was = -1; was !== window.__links; ) {
      was = window.__links;
      await frames(3);
      await new Promise((r) => setTimeout(r, 1000));
    }
    const out = { spots: game.getState().highlights().edges.length };
    const objects = [...isle.marks.children];
    const before = window.__marks();
    let builds = window.__builds();
    const links = window.__links;
    for (let i = 0; i < 5; i++) {
      game.setState((s) => ({ chat: [...s.chat, { id: 900 + i, seat: "x", player: null, name: "Pine", color: "#fff", text: "Hello", at: 0 }] }));
      game.getState().setChatDraft("Hello".slice(0, i + 1));
      game.setState({ banner: `Line ${i}` });
      await frames(2);
    }
    out.chat = { builds: window.__builds() - builds, links: window.__links - links, same: objects.length > 0 && objects.every((o, i) => o === isle.marks.children[i]) && before === window.__marks(), taps: isle.pickables.filter((o) => o.userData.kind === "edge").length };

    const id = game.getState().highlights().edges[0];
    game.getState().setPendingPlace({ kind: "edge", id });
    const lit = window.__marks();
    game.getState().setChatDraft("a");
    out.pick = { lit: lit !== before, kept: lit === window.__marks(), fresh: window.__fresh() };
    game.getState().setPendingPlace(null);
    out.pick.out = window.__marks() === before;

    // One thing changed at a time, always with the same spots.
    const change = (edit, extra = {}) => {
      builds = window.__builds();
      const s = structuredClone(game.getState().state);
      s.seq++;
      edit(s);
      game.setState({ state: s, ...extra });
      return { builds: window.__builds() - builds, fresh: window.__fresh() };
    };
    out.nothing = change(() => {});
    out.colour = change((s) => { s.players.find((p) => p.id === s.current).color = "#123456"; });
    // Online the spots come from the host, so they can be named before or after the home itself arrives.
    const corner = game.getState().state.vertices.find((v) => !v.building).id;
    game.setState({ highlights: () => ({ vertices: [corner], edges: [], hexes: [] }) });
    out.home = change((s) => { s.vertices.find((v) => v.id === corner).building = { playerId: s.current, type: "outpost" }; });
    out.land = change((s) => { const [a, b] = [s.hexes[0], s.hexes.find((h) => h.terrain !== s.hexes[0].terrain)]; [a.terrain, b.terrain] = [b.terrain, a.terrain]; });
    return out;
  });
  check(armed.spots > 2 && armed.chat.builds === 0, "chat lines, typed letters and banners build no marks", { spots: armed.spots, ...armed.chat });
  check(armed.chat.links === 0, "and link no shader", armed.chat.links);
  check(armed.chat.same && armed.chat.taps === armed.spots, "the marks stay as they were, each one still tappable", armed.chat.taps);
  check(armed.pick.lit && armed.pick.kept && armed.pick.fresh && armed.pick.out, "a picked path lights up on them, stays lit, and goes out", armed.pick);
  check(armed.nothing.builds === 0 && armed.nothing.fresh, "a new state with the same spots builds none", armed.nothing);
  check(armed.colour.builds === 1 && armed.colour.fresh, "another colour for the seat to act builds them again", armed.colour);
  check(armed.home.builds === 1 && armed.home.fresh, "a home that now stands on a spot does too", armed.home);
  check(armed.land.builds === 1 && armed.land.fresh, "and a new island", armed.land);
  check(errors.length === 0, "no page errors", errors);
} finally {
  await browser.close();
  await vite.close();
}
if (failures) {
  console.error(`keep-marks-prove: ${failures} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`keep-marks-prove: ok, ${checks} checks`);
process.exit(0);
