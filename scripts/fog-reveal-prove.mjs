// #3180: a fog reveal builds only the hexes it uncovers. A real host and real pages: p0's page builds paths into the fog until
// no path uncovers more, and p1's page watches. In p1's page the draws are real and motion is reduced; in p0's the draws are
// stubbed, so its times are the page's own work.
// 1. Every reveal keeps the board, its shore and the scenes of the terrains it showed, and builds the uncovered hexes.
// 2. From a reveal to its finished board, every frame drawn shows the old hexes' scenes. A plain slab stands only on the
//    uncovered hexes, and only until their scenes show.
// 3. The same reveals played again in p0's page alone, against a full build of the whole island there: every one sends at most a
//    fifth of its bytes, and the middle one's longest task and time to the finished board are at most a fifth of its own.
// 4. After every reveal the picture at two held moments is that of a full build of the same state. This covers a reveal that
//    lands while the one before it is still being built, and several reveals at once after a dropped line. Every hex has exactly
//    the triangles and the moving parts a full build gives it, and no pixel differs.
// 5. A reveal that throws, before its build or in the middle of joining the board, ends in a full build with every part right.
// 6. A new deal drops the board that grew: every shape, material and instance texture it held after any of the reveals.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-fog-reveal-"));
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ": " + detail : ""}`);
  if (!ok) fails.push(name);
};
let host, vite, browser;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

// p0 has one outpost and a path, and goods for every path. The rest of the island is under fog.
const CODE = "FOGG";
const names = ["Ember", "Tide", "Pine"];
const game = createGame({ humans: names.map((name) => ({ name })), bots: 0, seed: 91, wayfarerMode: "on", numberTokens: "official" });
Object.assign(game, { rollOff: null, current: "p0", log: [], phase: "main", setupIndex: 99, dice: [3, 4] });
const start = game.vertices.filter((v) => v.hexes.length === 3).sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
start.building = { playerId: "p0", kind: "outpost" };
game.edges.find((e) => e.va === start.id || e.vb === start.id).path = "p0";
game.robberHex = start.hexes[0];
game.players.find((p) => p.id === "p0").resources = { timber: 19, clay: 19, wool: 2, grain: 2, ore: 2 };
const seats = names.map((name, i) => ({ id: `s${i}`, name, color: PLAYER_COLORS[i], ready: false, pid: `p${i}`, secret: `fixture-${i}` }));
writeFileSync(path.join(dir, `${CODE}.json`), JSON.stringify({ code: CODE, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 3, savedAt: Date.now(), wayfarerMode: "on", victoryTarget: 10, numberTokens: "official", fog: "on", revealedHexIds: [] }));

// In the page: what it sends to the graphics card, its long tasks, a line that can be cut, and every frame's land.
const instrument = ([stub, hostUrl, code, secret]) => {
  localStorage.setItem("emberisle-seat", JSON.stringify({ host: new URL(hostUrl).href, code, secret }));
  localStorage.setItem("emberisle-jelly", "full");
  const P = WebGL2RenderingContext.prototype;
  const m = (window.__m = { bytes: 0, long: [], frames: 0, bad: [] });
  const { bufferData, bufferSubData } = P;
  P.bufferData = function (...a) { m.bytes += typeof a[1] === "number" ? a[1] : (a[1]?.byteLength ?? 0); return bufferData.apply(this, a); };
  P.bufferSubData = function (...a) { m.bytes += a[4] ? a[4] * a[2].BYTES_PER_ELEMENT : a[2].byteLength; return bufferSubData.apply(this, a); };
  if (stub) for (const n of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) P[n] = () => {};
  new PerformanceObserver((l) => l.getEntries().forEach((e) => m.long.push(Math.round(e.duration)))).observe({ type: "longtask" });
  const Real = window.WebSocket, open = new Set();
  let cut = false;
  window.WebSocket = class extends Real {
    constructor(url, p) {
      // The table's line alone, not the dev server's.
      const table = new URL(url).host === new URL(hostUrl).host;
      super(table && cut ? "ws://127.0.0.1:9" : url, p);
      if (table && !cut) open.add(this);
    }
  };
  window.__cut = (v) => { cut = v; if (v) for (const s of open) s.close(); open.clear(); };
  window.__done = (s = window.__emberisle?.getState().state) => {
    const i = window.__isle;
    return !!(i?.landReady && i.shore && !i.slabs && s?.hexes.every((h) => h.veiled || Number.isFinite(i.jellyBoard.groundAt(h.id, 0, 0))));
  };
  // Holds a build at its next breath (a 0 ms timer, jelly-reveal.ts and jelly-board.ts) until __release().
  window.__release = () => {};
  window.__hold = () => {
    window.__release();
    const real = window.setTimeout, queued = [];
    window.setTimeout = (f, ms, ...rest) => (ms ? real(f, ms, ...rest) : (queued.push([f, rest]), 0));
    window.__release = () => {
      window.setTimeout = real;
      for (const [f, rest] of queued.splice(0)) real(f, 0, ...rest);
    };
  };
  // Each frame drawn between __watch() and the finished board: the board there before still shows, and slabs stand on the new hexes alone.
  window.__watch = () => {
    const i = window.__isle, board = i.jellyBoard, shore = i.shore;
    const old = window.__emberisle.getState().state.hexes.filter((h) => !h.veiled).map((h) => h.id);
    Object.assign(m, { bytes: 0, long: [], frames: 0, bad: [], board, shore, tiles: board.kinds.map((k) => k.tile) });
    i.draw = function () {
      m.frames++;
      const s = i.lastState.hexes.filter((h) => !h.veiled);
      const bare = s.filter((h) => !Number.isFinite(i.landAppearance?.groundAt(h.id, 0, 0) ?? NaN)).map((h) => h.id);
      if (i.landAppearance !== board || !board.group.parent || i.shore !== shore || bare.some((id) => old.includes(id)) || (i.slabs?.count ?? 0) !== bare.length) m.bad.push(`${bare} bare, ${i.slabs?.count ?? 0} slabs, board ${i.landAppearance === board}`);
      return Object.getPrototypeOf(i).draw.call(i);
    };
  };
  window.__seen = () => {
    const i = window.__isle;
    delete i.draw;
    return { bytes: m.bytes, longest: Math.max(0, ...m.long), frames: m.frames, bad: m.bad, kept: i.jellyBoard === m.board && i.shore === m.shore && m.tiles.every((t) => i.jellyBoard.kinds.some((k) => k.tile === t)) };
  };
  // From here on the board shows what the proof gives it, not the table's own state.
  const show = (state) => {
    const i = window.__isle, set = Object.getPrototypeOf(i).setBoard;
    i.setBoard = () => {};
    set.call(i, state, { vertices: [], edges: [], hexes: [] }, false);
  };
  // Builds the whole board anew for a state.
  window.__fresh = (state) => {
    const i = window.__isle;
    i.lastLand = null;
    i.fogIds = [];
    show(state);
  };
  // Shows a state and measures until its board is finished and a quiet moment has passed.
  window.__timed = async (state, anew) => {
    const i = window.__isle;
    Object.assign(m, { bytes: 0, long: [] });
    const t0 = performance.now();
    (anew ? window.__fresh : show)(state);
    await new Promise((r) => { const t = setInterval(() => { if (window.__done(state)) { clearInterval(t); r(); } }, 5); });
    const ms = Math.round(performance.now() - t0), n = i.renders;
    // Two frames on, everything is sent; the pause lets the long tasks be reported.
    await new Promise((r) => { const t = setInterval(() => { if (i.renders > n + 1) { clearInterval(t); setTimeout(r, 100); } }, 5); });
    return { ms, bytes: m.bytes, longest: Math.max(0, ...m.long) };
  };
  // What each hex is made of, whatever the order (a pivot with a delay under 0 is never read): the sum of its baked triangles, and of its moving parts where they stand now.
  window.__parts = () => {
    const j = window.__isle.jellyBoard, out = {}, slot = {}, num = new Float32Array(1), bits = new Uint32Array(num.buffer);
    for (const [id, { h }] of j.byHex) { slot[h.slot] = id; out[id] = { tris: 0, sum: 0, moving: 0, at: 0 }; }
    const mix = (n, v) => { num[0] = v; return (Math.imul(n ^ bits[0], 16777619) + (n >>> 13)) >>> 0; };
    for (const m of j.bakes) {
      const g = m.geometry, idx = g.index.array, all = ["position", "normal", "color", "aPivot", "uv", "aCrack"].filter((a) => g.getAttribute(a)).map((a) => g.getAttribute(a)), hex = g.getAttribute("aHex").array, piv = g.getAttribute("aPivot");
      for (let i = 0; i < g.drawRange.count; i += 3) {
        let n = 2166136261;
        for (let c = 0; c < 3; c++) for (const a of all) for (let k = 0; k < a.itemSize; k++) if (a !== piv || a.array[idx[i + c] * 4 + 3] >= 0) n = mix(n, a.array[idx[i + c] * a.itemSize + k]);
        const o = out[slot[hex[idx[i]]]];
        o.tris++;
        o.sum = (o.sum + n) % 4294967296;
      }
    }
    for (const k of j.kinds)
      for (const L of k.leaves) if (L.batch) k.hexes.forEach((h, hi) => {
        for (let q = 0; q < L.n; q++) {
          const id = L.ids[hi * L.n + q], mesh = L.batch.mesh;
          let n = 2166136261;
          if (mesh.getVisibleAt(id)) for (const v of mesh.getMatrixAt(id, L.o.matrix.clone()).elements) n = mix(n, v);
          out[h.id].moving += L.batch.tris.get(mesh.getGeometryIdAt(id));
          out[h.id].at = (out[h.id].at + n) % 4294967296;
        }
      });
    return JSON.stringify(Object.entries(out).sort());
  };
  // The board's picture at a held moment, from a camera that never moves.
  window.__shot = (state, t) => {
    const i = window.__isle;
    i.refit = () => {};
    Object.getPrototypeOf(i).setBoard.call(i, state, { vertices: [], edges: [], hexes: [] }, false);
    i.jellyBoard.setAge(t);
    i.jellyBoard.update(t, true, true);
    i.shore.update(t);
    i.draw();
    const c = document.createElement("canvas"), src = i.renderer.domElement;
    c.width = src.width; c.height = src.height;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    return g.getImageData(0, 0, c.width, c.height);
  };
};
const MOMENTS = [7.3, 21.9];
const finished = (page) => page.waitForFunction(() => window.__done(), null, { polling: 20, timeout: 90000 });

try {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), SAVE_MS: "20", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", TURN_MS: "600000", ACT_CAP: "1000", ACT_RATE: "1000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ws = `ws://127.0.0.1:${await waitForHostPort(host)}`;
  const want = Number(process.env.VITE_PORT) || 0;
  vite = await createServer({ server: { host: "127.0.0.1", port: want, strictPort: want !== 0 }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=${encodeURIComponent(ws)}`;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const errors = [];
  const sit = async (seat, stub, viewport) => {
    const context = await browser.newContext({ viewport, reducedMotion: stub ? "no-preference" : "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`p${seat}: ${e.message}`));
    await page.addInitScript(instrument, [stub, ws, CODE, `fixture-${seat}`]);
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle?.getState().state?.hexes.some((h) => h.veiled) && window.__done(), null, { polling: 100, timeout: 90000 });
    return page;
  };
  const a = await sit(0, true, { width: 440, height: 956 });
  const b = await sit(1, false, { width: 440, height: 440 });
  const opening = await b.evaluate(() => { window.__states = []; return window.__emberisle.getState().state; });

  // The next legal path on the shortest way to a veiled hex, sent to the host as a tap would send it. Answers how many hexes it uncovers.
  const build = () => a.evaluate(async () => {
    const g = window.__emberisle.getState(), s = g.state, at = new Map(s.vertices.map((v) => [v.id, v])), veiled = new Set(s.hexes.filter((h) => h.veiled).map((h) => h.id));
    const lifts = (e) => at.get(e.va).hexes.filter((h) => at.get(e.vb).hexes.includes(h) && veiled.has(h)).length;
    const far = (first) => {
      let ring = [first], n = 0;
      const seen = new Set([first.id]);
      while (ring.length) {
        if (ring.some(lifts)) return n;
        ring = s.edges.filter((e) => !e.path && !seen.has(e.id) && ring.some((r) => [r.va, r.vb].some((v) => v === e.va || v === e.vb)));
        ring.forEach((e) => seen.add(e.id));
        n++;
      }
      return Infinity;
    };
    const best = (g.legal.path ?? []).map((id) => s.edges.find((e) => e.id === id)).map((e) => ({ e, n: far(e) })).sort((x, y) => x.n - y.n)[0];
    if (!best || best.n === Infinity) return null;
    const n = lifts(best.e);
    if (!g.dispatch({ type: "buildPath", edgeId: best.e.id }).ok) return null;
    await new Promise((r) => { const t = setInterval(() => { if (window.__emberisle.getState().state.edges.find((e) => e.id === best.e.id).path) { clearInterval(t); r(); } }, 10); });
    return n;
  });
  const veiledIn = (page) => page.evaluate(() => window.__emberisle.getState().state.hexes.filter((h) => h.veiled).length);
  // Both pages have the host's newest veil, and p1's board is finished; its picture is kept for later.
  const level = async () => {
    const n = await veiledIn(a);
    await b.waitForFunction((n) => window.__emberisle.getState().state.hexes.filter((h) => h.veiled).length === n && window.__done(), n, { polling: 20, timeout: 90000 });
  };
  const keep = (label) => b.evaluate(([label, times]) => { const state = window.__emberisle.getState().state; window.__states.push({ label, state, was: times.map((t) => window.__shot(state, t)), parts: window.__parts() }); }, [label, MOMENTS]);

  // Reveals, one at a time; the third to fifth builds go in a burst, and the sixth to eighth while p1's line is down.
  const seen = [];
  let held = 0;
  for (let n = 0; n < 14; n++) {
    await a.evaluate(() => window.__watch());
    if (seen.length !== 3 || held) await b.evaluate(() => window.__watch());
    // p1's build of the first path is held open for the second, so a late look can't miss it (#3520).
    if (seen.length === 1) await b.evaluate(() => window.__hold());
    const lifted = await build();
    if (!lifted) await b.evaluate(() => window.__release());
    if (lifted === null) break;
    if (!lifted) { await a.evaluate(() => window.__seen()); await b.evaluate(() => window.__seen()); continue; }
    if (seen.length === 1) {
      // A second path at once, while p1 still builds the hexes of the first.
      const first = await b.waitForFunction(() => {
        const i = window.__isle;
        return i.slabs && i.lastState.hexes.filter((h) => !h.veiled && Number.isNaN(i.jellyBoard.groundAt(h.id, 0, 0))).map((h) => h.id);
      }, null, { polling: 5, timeout: 30000 }).then((ids) => ids.jsonValue(), () => null);
      let more = 0;
      while (more === 0) more = await build();
      // The second path's state is on p1's page too, and the first one's hexes are still bare there.
      await b.waitForFunction((n) => window.__emberisle.getState().state.hexes.filter((h) => h.veiled).length === n, await veiledIn(a), { polling: 5, timeout: 30000 });
      const busy = !!first && await b.evaluate((ids) => ids.every((id) => Number.isNaN(window.__isle.jellyBoard.groundAt(id, 0, 0))), first);
      await b.evaluate(() => window.__release());
      check("a second reveal reached the host during the first one's build", busy && more > 0, `${more} more`);
    }
    await finished(a);
    seen.push(await a.evaluate(() => window.__seen()));
    await level();
    const v = await b.evaluate(() => window.__seen());
    check(`reveal ${seen.length}: the board, its shore and its scenes stay on both pages`, v.kept && seen.at(-1).kept);
    check(`reveal ${seen.length}: every frame shows the old hexes, and slabs on the new ones alone`, v.frames > 0 && !v.bad.length && !seen.at(-1).bad.length, `${v.frames} and ${seen.at(-1).frames} frames${[...v.bad, ...seen.at(-1).bad].slice(0, 2).map((x) => "; " + x).join("")}`);
    await keep(`reveal ${seen.length}`);
    if (seen.length === 3 && !held) {
      // p1's line drops, two reveals pass, and it comes back to both at once.
      await b.evaluate(() => { window.__watch(); window.__cut(true); });
      const from = await veiledIn(a);
      for (let more = 0; more < 2; ) more += (await build()) ? 1 : 0;
      await finished(a);
      const missed = from - await veiledIn(a), stale = await veiledIn(b);
      await b.evaluate(() => window.__cut(false));
      await level();
      const r = await b.evaluate(() => window.__seen());
      check("a page back from a dropped line takes the reveals it missed on the same board", stale === from && missed >= 2 && r.kept && !r.bad.length, `${missed} hexes at once${r.bad.slice(0, 2).map((x) => "; " + x).join("")}`);
      await keep("after the dropped line");
      held = 1;
    }
  }
  const left = await veiledIn(a);
  check("the paths uncover most of the island", seen.length >= 5 && left <= 6, `${seen.length} reveals measured, ${left} hexes left veiled`);

  // Every kept picture against a full build of its state.
  const count = await b.evaluate(() => window.__states.length);
  for (let i = 0; i < count; i++) {
    await b.evaluate((i) => window.__fresh(window.__states[i].state), i);
    await b.waitForFunction((i) => window.__done(window.__states[i].state), i, { polling: 20, timeout: 90000 });
    const r = await b.evaluate(([i, times]) => {
      const { label, state, was, parts } = window.__states[i];
      const off = times.map((t, k) => {
        const [p, q] = [was[k].data, window.__shot(state, t).data];
        let n = p.length === q.length ? 0 : Infinity;
        for (let j = 0; j < p.length; j += 4) if (p[j] !== q[j] || p[j + 1] !== q[j + 1] || p[j + 2] !== q[j + 2]) n++;
        return n;
      });
      let lit = 0;
      for (let j = 0; j < was[0].data.length; j += 4) if (was[0].data[j] !== was[1].data[j]) lit++;
      return { label, off, lit, same: window.__parts() === parts, hexes: window.__isle.jellyBoard.byHex.size };
    }, [i, MOMENTS]);
    check(`${r.label}: every hex has a full build's triangles and moving parts`, r.same, `${r.hexes} hexes`);
    check(`${r.label}: the picture is a full build's`, r.off.every((n) => n === 0), `${r.off.join(" and ")} of 193600 pixels differ`);
    if (!i) check("the two held moments are different pictures", r.lit > 0, `${r.lit} pixels`);
  }

  const states = await b.evaluate(() => window.__states.map((x) => x.state));
  await b.context().close();

  // The same reveals and a full build of the whole island, in p0's page alone.
  const whole = { ...states.at(-1), hexes: game.hexes };
  // The best time of each over several rounds: a pause of the machine hits some rounds, a stall of the game's own hits all of
  // them. Three rounds, and up to five more while a busy machine still hides the answer.
  const rounds = [];
  let run;
  do {
    await a.evaluate((s) => window.__timed(s, true), opening);
    const round = [];
    for (const s of [...states, whole]) round.push(await a.evaluate(([s, anew]) => window.__timed(s, anew), [s, s === whole]));
    rounds.push(round);
    const best = round.map((_, i) => { const of = (k) => rounds.map((r) => r[i][k]); return { bytes: Math.max(...of("bytes")), longest: Math.min(...of("longest")), ms: Math.min(...of("ms")) }; });
    run = { reveals: best.slice(0, -1), full: best.at(-1) };
  } while (rounds.length < 3 || (rounds.length < 8 && run.reveals.filter((x) => x.longest).length > (states.length - 1) >> 1));
  const MB = (n) => (n / 1e6).toFixed(1) + " MB", of = (k) => run.reveals.map((x) => x[k]), mid = (k) => of(k).sort((x, y) => x - y)[states.length >> 1];
  check("every reveal sends at most a fifth of a full build's bytes", Math.max(...of("bytes")) * 5 <= run.full.bytes, `${of("bytes").map(MB).join(", ")} against ${MB(run.full.bytes)}`);
  check("the middle reveal's longest task is at most a fifth of a full build's", mid("longest") * 5 <= run.full.longest, `${of("longest").join(", ")} ms (0: none over 50 ms) against ${run.full.longest} ms`);
  check("the middle reveal's finished board comes in at most a fifth of a full build's time", mid("ms") * 5 <= run.full.ms, `${of("ms").join(", ")} ms against ${run.full.ms} ms`);

  // The reveal that lifts the last fog also frees the puffs' shape, as a full build does.
  await a.evaluate((s) => window.__timed(s, true), states.at(-1));
  const last = await a.evaluate(async (s) => {
    const isle = window.__isle, board = isle.jellyBoard, puffs = isle.fogPuffs;
    let gone = false;
    puffs?.geometry.addEventListener("dispose", () => (gone = true));
    await window.__timed(s, false);
    return { had: !!puffs, kept: isle.jellyBoard === board, left: isle.fogPuffs, gone };
  }, whole);
  check("the last reveal frees the fog puffs' shape", last.had && last.kept && last.left === null && last.gone, JSON.stringify(last));

  // A reveal that throws once: the whole island is built instead, and frames go on.
  // Each hex's triangles, in place and moving; where a moving part stands is of the moment.
  const made = (parts) => JSON.stringify(JSON.parse(parts).map(([id, x]) => [id, x.tris, x.sum, x.moving]));
  const right = made(await a.evaluate(async (s) => { await window.__timed(s, true); return window.__parts(); }, whole));
  for (const where of ["before its build", "while it joins the board"]) {
    await a.evaluate((s) => window.__timed(s, true), opening);
    const r = await a.evaluate(async ([s, where]) => {
      const i = window.__isle, was = i.jellyBoard, join = where !== "before its build";
      // The renderer's own second call comes through; the table's do not.
      const { setBoard } = Object.getPrototypeOf(i);
      Object.defineProperty(i, "setBoard", { configurable: true, get: () => (state, ...rest) => { if (state === i.lastState) setBoard.call(i, state, ...rest); }, set() {} });
      const on = join ? Object.getPrototypeOf([...was.batches.values()][0].mesh) : i, name = join ? "setInstanceCount" : "addToken", real = on[name];
      let threw = 0;
      on[name] = () => { on[name] = real; threw++; throw new Error("thrown by the proof"); };
      const done = await Promise.race([window.__timed(s, false).then(() => "", (e) => e.message), new Promise((r) => setTimeout(() => r("never finished"), 30000))]);
      on[name] = real;
      Object.defineProperty(i, "setBoard", { configurable: true, writable: true, value: () => {} });
      return { threw, done, anew: i.jellyBoard !== was, parts: done ? "[]" : window.__parts() };
    }, [whole, where]);
    check(`a reveal that throws ${where} ends in a full build`, r.threw === 1 && !r.done && r.anew && made(r.parts) === right, JSON.stringify({ ...r, parts: made(r.parts) === right }));
  }

  // A new deal: other numbers, so nothing of the grown board may stay.
  await a.evaluate((s) => window.__timed(s, true), opening);
  for (const s of states) {
    await a.evaluate((s) => window.__timed(s, false), s);
    await a.evaluate(() => {
      const held = (window.__held ??= new Map());
      for (const o of window.__isle.jellyBoard.group.children)
        for (const x of [o.geometry, o.material, o._matricesTexture, o._indirectTexture, o._colorsTexture])
          if (x && !held.has(x)) { held.set(x, false); x.addEventListener("dispose", () => held.set(x, true)); }
    });
  }
  const freed = await a.evaluate(async (s) => {
    const was = window.__isle.jellyBoard, live = () => [...window.__held.values()].filter((gone) => !gone).length, held = live();
    await window.__timed({ ...s, hexes: s.hexes.map((h) => (h.veiled || h.pip == null ? h : { ...h, pip: h.pip === 2 ? 3 : 2 })) }, false);
    return { empty: !was.group.children.length && !was.kinds.length && !was.byHex.size, seen: window.__held.size, held, left: live() };
  }, states.at(-1));
  check("a new deal drops the grown board and all it held", freed.empty && freed.held > 0 && freed.left === 0, `${freed.seen} parts over the reveals, ${freed.held} held before, ${freed.left} after`);
  check("no page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
} finally {
  await browser?.close();
  await vite?.close();
  host?.kill();
}
assert.equal(fails.length, 0, `failed: ${fails.join("; ")}`);
console.log("fog-reveal-prove: ok");
process.exit(0);
