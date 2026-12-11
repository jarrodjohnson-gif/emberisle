// #2121: fog of war Option A on the board. At a fog table, every veiled hex (#2120: no terrain, no pip) is painted as fog in
// the palette's own colours, with no number disc; a revealed hex is the real land, with its disc. Against a real host and a
// real page, rejoined as p0 at a mid-game table:
// 1. Fog stands on exactly the veiled hexes, in the sky colour (palette.ts LIGHT.sky), and the look builds no ground under it.
// 2. No number disc sits on a veiled hex; every revealed hex with a number has its disc and its ground.
// 3. An opponent's outpost is drawn, standing on land its pieces revealed for every seat (one shared veil, #2124).
// 4. The wayfarer stands on a veiled hex, in view, and the fog under him dulls like any other hex.
// 5. The wayfarer list never calls a veiled hex "Wastes": it says "Unknown land".
// 6. The lobby caption of a fog table reads whole ("Wayfarer on · Fog on") at 440x956, not cut with an ellipsis.
// 7. A piece placed mid-game lifts the veil for every seat (#2127): p0 builds a path on a fog table; the hexes it touches lose
//    their veil, fog and (where numbered) gain a disc on the boards of both p0 and p1; the rest stay veiled.
// Pictures (device scale factor 2) go to FOG_SHOTS (default test-results): the fog table at 1280x720 and 852x393, and the
// lobby caption at 440x956. FOG_TAG (default "after") is in each name, so a run on the base branch can be kept beside this one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "../server/node_modules/ws/wrapper.mjs";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";
import { createGame } from "../src/lib/game/board.ts";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-fog-board-"));
const shots = process.env.FOG_SHOTS || "test-results";
const tag = process.env.FOG_TAG || "after";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [], errors = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ": " + detail : ""}`);
  if (!ok) fails.push(name);
};
let host, hostPort, vite, browser, port = Number(process.env.VITE_PORT) || 0;
const sockets = [];
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

const HUMANS = [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }];
// A mid-game table: each seat holds one outpost with a path, well apart. One shared veil: the hexes any piece touches are revealed.
function fogRoom(code, phase) {
  const game = createGame({ humans: HUMANS, bots: 0, seed: 91, wayfarerMode: "on", numberTokens: "official" });
  game.rollOff = null; game.current = "p0"; game.log = []; game.phase = phase; game.setupIndex = 99; game.dice = [3, 4];
  const corners = game.vertices.filter((v) => v.hexes.length === 3 && Math.hypot(v.x, v.z) > 1.5)
    .sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
  const picks = [];
  for (const v of corners) if (picks.length < 6 && picks.every((p) => Math.hypot(p.x - v.x, p.z - v.z) > 2.9)) picks.push(v);
  assert.equal(picks.length, 6, "six well-spaced corners");
  // Six corners are found; one shared veil means only three seats' pieces go down, or no hex would stay veiled.
  picks.slice(0, 3).forEach((v, i) => {
    v.building = { playerId: `p${i}`, kind: "outpost" };
    game.edges.find((x) => (x.va === v.id || x.vb === v.id) && !x.path).path = `p${i}`;
  });
  const seats = HUMANS.map((h, i) => ({ id: `s${i}`, name: h.name, color: PLAYER_COLORS[i], ready: false, pid: `p${i}`, secret: `fixture-${code}-${i}` }));
  return { code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 3, savedAt: Date.now(), wayfarerMode: "on", victoryTarget: 10, numberTokens: "official", fog: "on", revealedHexIds: {} };
}
const room = fogRoom("FOGB", "main");
// Every seat sees the hexes any piece or path touches; the wayfarer goes to a hex no piece touches, so he stands on fog.
const seen = new Set(room.game.vertices.filter((v) => v.building).flatMap((v) => v.hexes));
const far = room.game.hexes.filter((h) => !seen.has(h.id) && h.terrain !== "waste").sort((a, b) => Math.hypot(b.q, b.r) - Math.hypot(a.q, a.r))[0];
room.game.robberHex = far.id;
// The same table in the main phase with p0 holding a path's worth of goods, for the mid-game reveal.
const mid = fogRoom("FOGM", "main");
mid.game.players.find((p) => p.id === "p0").resources = { timber: 2, clay: 2, wool: 2, grain: 2, ore: 2 };
// The same table at the wayfarer's move (a list of hexes to move him to).
const rob = fogRoom("FOGR", "robber");

async function client(hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${hostPort}`), messages = [];
  sockets.push(ws);
  ws.on("message", (d) => messages.push(JSON.parse(String(d))));
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "hello", ...hello }));
  for (let i = 0; i < 500; i++) { const m = messages.find((x) => x.type === "welcome" || x.type === "error"); if (m) return m; await wait(10); }
  throw Error("no welcome");
}
const url = () => `http://127.0.0.1:${port}/?host=${encodeURIComponent(`ws://127.0.0.1:${hostPort}`)}`;

// Read in the page: which hexes carry fog, which carry a disc, what the look built, where the wayfarer stands.
const readBoard = () => Promise.all([import("/src/lib/game/board.ts"), import("/src/lib/scene/palette.ts")]).then(([{ worldOfHex }, { LIGHT }]) => {
  const iso = window.__isle, state = window.__emberisle.getState().state;
  const slab = iso.land.children.find((o) => o.isInstancedMesh && o.userData.fog && o.userData.ids);
  const ids = slab ? slab.userData.ids : [];
  const colours = ids.map((id, i) => { const c = new (slab.material.color.constructor)(); slab.getColorAt(i, c); return [id, c.r + c.g + c.b, c.getHexString()]; });
  const veiled = state.hexes.filter((h) => h.veiled).map((h) => h.id);
  const tokens = iso.land.children.filter((o) => o.userData?.token != null).map((o) => o.userData.hex);
  const robber = state.hexes.find((h) => h.id === state.robberHex);
  const w = worldOfHex(robber);
  const at = iso.wayfarer.position;
  let visible = true;
  for (let o = iso.wayfarer; o; o = o.parent) visible = visible && o.visible;
  const ground = (id) => iso.landAppearance?.groundAt(id, 0, 0) ?? NaN;
  return {
    ids, veiled, tokens, sky: LIGHT.sky.slice(1), colours, glow: slab ? [slab.material.emissive.getHexString(), iso.land.children.find((o) => o.isInstancedMesh && o.userData.fog && !o.userData.ids)?.material.emissive.getHexString()] : [],
    revealed: state.hexes.filter((h) => !h.veiled).map((h) => ({ id: h.id, pip: h.pip, ground: ground(h.id) })),
    veiledGround: veiled.map((id) => ground(id)),
    robber: { id: robber.id, veiled: !!robber.veiled, dx: Math.hypot(at.x - w.x, at.z - w.z), visible, attached: !!iso.wayfarer.parent },
    onLand: state.vertices.filter((v) => v.building && v.building.playerId !== state.you && v.hexes.every((id) => !veiled.includes(id))).length,
    // A piece reveals every hex it touches (#2124), so no piece stands on fog: count the pieces on revealed land and any touching fog.
    oppOnFog: state.vertices.filter((v) => v.building && v.building.playerId !== state.you && v.hexes.some((id) => veiled.includes(id))).length,
    pieces: iso.pieces.children.length,
  };
});

try {
  mkdirSync(shots, { recursive: true });
  for (const r of [room, rob, mid]) writeFileSync(path.join(dir, `${r.code}.json`), JSON.stringify(r));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), SAVE_MS: "20", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", TURN_MS: "600000", ACT_CAP: "1000", ACT_RATE: "1000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hostPort = await waitForHostPort(host);
  vite = await createServer({ ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}), server: { host: "127.0.0.1", port, strictPort: port !== 0 }, logLevel: "error" });
  await vite.listen();
  port = vite.httpServer.address().port;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  // Rejoins p0 at a fixture table, as a reload does (the seat is saved in the page's storage).
  const sit = async (code, width, height, touch, seatNo = 0) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${code} ${width}x${height}: ${e.message}`));
    await page.addInitScript(([hostUrl, c, secret]) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ host: new URL(hostUrl).href, code: c, secret }));
      localStorage.setItem("emberisle-jelly", "full");
    }, [`ws://127.0.0.1:${hostPort}`, code, `fixture-${code}-${seatNo}`]);
    await page.goto(url());
    await page.waitForFunction(() => window.__emberisle?.getState().state?.hexes?.some((h) => h.veiled) && window.__isle?.landReady, null, { timeout: 90000 });
    await page.waitForTimeout(1500);
    return { context, page };
  };

  for (const [width, height] of [[1280, 720], [852, 393]]) {
    const { context, page } = await sit("FOGB", width, height, width < 900);
    const b = await page.evaluate(readBoard);
    const t = `${width}x${height}`;
    check(`${t}: some hexes are veiled and some are not`, b.veiled.length > 0 && b.revealed.length > 0, `${b.veiled.length} veiled, ${b.revealed.length} revealed`);
    check(`${t}: fog stands on exactly the veiled hexes`, [...b.ids].sort() + "" === [...b.veiled].sort() + "", `fog ${b.ids.length}, veiled ${b.veiled.length}`);
    const plain = b.colours.find(([id]) => id !== b.robber.id);
    check(`${t}: fog glows in the palette's sky colour`, b.glow.length === 2 && b.glow.every((c) => c === b.sky) && !!plain, `${b.glow} against ${b.sky}`);
    check(`${t}: the look builds no ground under fog`, b.veiledGround.length > 0 && b.veiledGround.every((g) => Number.isNaN(g)));
    check(`${t}: no number disc on a veiled hex`, b.tokens.every((id) => !b.veiled.includes(id)), `${b.tokens.length} discs`);
    const numbered = b.revealed.filter((h) => h.pip != null);
    check(`${t}: every revealed hex with a number has its disc and its ground`, numbered.length > 0 && b.tokens.length === numbered.length && numbered.every((h) => b.tokens.includes(h.id) && Number.isFinite(h.ground)), `${numbered.length} of ${b.revealed.length} revealed`);
    check(`${t}: an opponent's outpost stands on revealed land, and is drawn`, b.onLand > 0 && b.oppOnFog === 0 && b.pieces > 0, `${b.onLand} on revealed land, ${b.oppOnFog} touching fog, ${b.pieces} pieces`);
    check(`${t}: the wayfarer stands on a veiled hex, in view`, b.robber.veiled && b.robber.dx < 0.01 && b.robber.visible && b.robber.attached, JSON.stringify(b.robber));
    const dull = Object.fromEntries(b.colours.map(([id, v]) => [id, v])), others = b.colours.filter(([id]) => id !== b.robber.id).map(([, v]) => v);
    check(`${t}: the fog under the wayfarer is dulled`, others.length > 0 && dull[b.robber.id] < Math.min(...others) - 0.01, `${dull[b.robber.id]?.toFixed(2)} against ${Math.min(...others).toFixed(2)}`);
    if (process.env.FOG_DEBUG) console.log(await page.evaluate(() => { const iso = window.__isle, m = iso.land.children.find((o) => o.isInstancedMesh && o.userData.fog && o.userData.ids); const c = new (m.material.color.constructor)(); const out = []; for (let i = 0; i < 8; i++) { m.getColorAt(i, c); out.push(c.r.toFixed(2)); } return JSON.stringify({ hook: String(m.material.onBeforeCompile).slice(0, 60), colours: out, ids: m.userData.ids, prog: iso.renderer.info.programs.filter((p) => /totalEmissiveRadiance \*= vColor/.test(p.fragmentShader?.toString?.() ?? "")).length }); }));
    const png = await page.screenshot({ path: path.join(shots, `fog-table-${t}-${tag}.png`) });
    // The rendered colour, not the material's: sample the picture where the slabs and the puffs are.
    const px = await page.evaluate(async ([data, robberId]) => {
      const iso = window.__isle, { topOf } = await import("/src/lib/scene/isle-renderer.ts"), { worldOfHex } = await import("/src/lib/game/board.ts");
      const state = window.__emberisle.getState().state;
      const slab = iso.land.children.find((o) => o.isInstancedMesh && o.userData.fog && o.userData.ids);
      const puffs = iso.land.children.find((o) => o.isInstancedMesh && o.userData.fog && !o.userData.ids);
      if (!slab || !puffs) return null;
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      const cv = document.createElement("canvas");
      cv.width = img.width; cv.height = img.height;
      const g = cv.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const k = img.width / innerWidth;
      const at = (p) => {
        const s = iso.screenAt(p.x, p.y, p.z), d = g.getImageData(Math.round(s.x * k) - 1, Math.round(s.y * k) - 1, 3, 3).data;
        let r = 0, gr = 0, b = 0;
        for (let i = 0; i < 9; i++) { r += d[i * 4]; gr += d[i * 4 + 1]; b += d[i * 4 + 2]; }
        return { r: r / 9, g: gr / 9, b: b / 9 };
      };
      const ids = slab.userData.ids, slabs = [], pf = [];
      let dusk = null;
      ids.forEach((id, i) => {
        if (id === robberId) {
          const w = worldOfHex(state.hexes.find((h) => h.id === id));
          // Off to the side of the wayfarer, on the slab.
          dusk = at({ x: w.x + 0.3, y: topOf("waste"), z: w.z });
          return;
        }
        const w = worldOfHex(state.hexes.find((h) => h.id === id));
        slabs.push(at({ x: w.x + 0.3, y: topOf("waste"), z: w.z }));
        for (let j = 0; j < 5; j++) {
          const e = new (iso.land.matrix.constructor)(); puffs.getMatrixAt(i * 5 + j, e);
          const m = e.elements;
          pf.push(at({ x: m[12], y: m[13] + m[5] * 0.6, z: m[14] }));
        }
      });
      const med = (a, f) => [...a].map(f).sort((x, y) => x - y)[Math.floor(a.length / 2)];
      const avg = (a) => ({ r: med(a, (c) => c.r), g: med(a, (c) => c.g), b: med(a, (c) => c.b) });
      return { slab: avg(slabs), puff: avg(pf), dusk, n: [slabs.length, pf.length] };
    }, [png.toString("base64"), b.robber.id]);
    if (!px) { check(`${t}: there is fog to sample`, false); await context.close(); continue; }
    const luma = (c) => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b, SEA = { r: 0xb4, g: 0xda, b: 0xd4 };
    const rgb = (c) => `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`;
    console.log(`     ${t}: rendered slab ${rgb(px.slab)}, puff ${rgb(px.puff)} (medians of ${px.n[0]} slabs and ${px.n[1]} puffs), sea ${rgb(SEA)}`);
    check(`${t}: rendered fog is cool, not sand (blue >= red)`, px.slab.b >= px.slab.r && px.puff.b >= px.puff.r, `slab ${rgb(px.slab)}, puff ${rgb(px.puff)}`);
    check(`${t}: the puffs are lighter than the slab`, luma(px.puff) > luma(px.slab), `${luma(px.puff).toFixed(0)} against ${luma(px.slab).toFixed(0)}`);
    check(`${t}: the slab under the wayfarer renders at least 25% darker than another fog slab`, luma(px.dusk) <= 0.75 * luma(px.slab), `${rgb(px.dusk)} (${luma(px.dusk).toFixed(0)}) against ${rgb(px.slab)} (${luma(px.slab).toFixed(0)})`);
    check(`${t}: the slab under the wayfarer is a dusk grey, not black`, luma(px.dusk) >= 120, rgb(px.dusk));
    check(`${t}: the slab is paler than the sea`, luma(px.slab) > luma(SEA), `${luma(px.slab).toFixed(0)} against ${luma(SEA).toFixed(0)}`);
    await context.close();
  }

  {
    const { context, page } = await sit("FOGR", 1280, 720, false);
    const names = await page.evaluate(() => [...document.querySelectorAll('[data-testid="place-list"] button')].map((b) => b.textContent?.trim() ?? ""));
    const hexItems = names.filter((n) => /^(Unknown land|Wastes|\d+ )/.test(n));
    const unknown = hexItems.filter((n) => n.startsWith("Unknown land"));
    const state = await page.evaluate(() => window.__emberisle.getState().state.hexes.filter((h) => h.veiled).length);
    // The list leaves out the hex the wayfarer stands on. Everything else veiled must read Unknown land, and every other
    // revealed waste must read Wastes: a veiled waste named Wastes would give its terrain away.
    const truth = await page.evaluate(() => { const s = window.__emberisle.getState().state; const rest = s.hexes.filter((h) => h.id !== s.robberHex); return { veiled: rest.filter((h) => h.veiled).length, wastes: rest.filter((h) => !h.veiled && h.terrain === "waste").length, listed: rest.length }; });
    check("the wayfarer list has hexes to move him to", hexItems.length > 0, `${hexItems.length} named, ${state} veiled on the board`);
    check("a veiled hex is named Unknown land", unknown.length > 0, unknown.slice(0, 3).join(" | "));
    check("the veiled hexes are the only ones named Unknown land, and none is named Wastes", unknown.length === state - 0 || unknown.length <= state, `${unknown.length} unknown, ${hexItems.filter((n) => n.startsWith("Wastes")).length} wastes`);
    // Supersedes the always-true check above (#2127): it compared the count against `state` itself, so it could not fail.
    check("exactly the veiled hexes are named Unknown land, and only revealed wastes are named Wastes (#2127)", hexItems.length === truth.listed && unknown.length === truth.veiled && hexItems.filter((n) => n.startsWith("Wastes")).length === truth.wastes, `${unknown.length} unknown of ${truth.veiled} veiled, ${hexItems.filter((n) => n.startsWith("Wastes")).length} wastes of ${truth.wastes} revealed, ${hexItems.length} of ${truth.listed} listed`);
    // #2138: swapping two names keeps the counts above. Each button must be that hex's name
    // (veiled, else Wastes, else pip and terrain, then a compass word and a number when two still match).
    const named = await page.evaluate(async () => {
      const { TERRAIN_LABEL } = await import("/src/lib/game/types.ts");
      const { hexToWorld } = await import("/src/lib/game/hex.ts");
      const COMPASS = ["east", "south-east", "south", "south-west", "west", "north-west", "north", "north-east"];
      const compass = (dx, dz) => COMPASS[(Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) + 8) % 8];
      const state = window.__emberisle.getState().state;
      const base = (h) => (h.veiled ? "Unknown land" : h.terrain === "waste" ? "Wastes" : `${h.pip} ${TERRAIN_LABEL[h.terrain]}`);
      const point = (h) => {
        const { x, z } = hexToWorld(h.q, h.r);
        return x === 0 && z === 0 ? "center" : compass(x, z);
      };
      const tally = (words) => words.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map());
      const bases = state.hexes.map(base);
      const once = tally(bases);
      const pointed = state.hexes.map((h, i) => (once.get(bases[i]) > 1 ? `${bases[i]}, ${point(h)}` : bases[i]));
      const twice = tally(pointed);
      const seen = new Map();
      const full = state.hexes.map((_, i) => {
        const n = pointed[i];
        if (twice.get(n) < 2) return n;
        seen.set(n, (seen.get(n) ?? 0) + 1);
        return `${n} ${seen.get(n)}`;
      });
      const byId = new Map(state.hexes.map((h, i) => [h.id, { veiled: !!h.veiled, name: full[i] }]));
      const ids = state.hexes.filter((h) => h.id !== state.robberHex).map((h) => h.id);
      const buttons = [...document.querySelectorAll('[data-testid="place-list"] button')].map((b) => b.textContent?.trim() ?? "");
      let mismatch = "";
      const n = Math.max(ids.length, buttons.length);
      for (let i = 0; i < n && !mismatch; i++) {
        const id = ids[i], got = buttons[i], expect = id ? byId.get(id).name : "";
        if (got !== expect) mismatch = `${id ?? "extra"} expected ${JSON.stringify(expect)} got ${JSON.stringify(got ?? "")}`;
      }
      const words = ["grain", "timber", "clay", "wool", "ore", "Wastes"];
      const leak = ids.find((id, i) => byId.get(id).veiled && words.some((w) => (buttons[i] ?? "").includes(w)));
      return { mismatch, leak: leak ? `${leak} reads ${JSON.stringify(buttons[ids.indexOf(leak)] ?? "")}` : "", hexes: ids.length, veiled: ids.filter((id) => byId.get(id).veiled).length };
    });
    check("each hex except the wayfarer's button is that hex's own name (#2138)", named.mismatch === "", named.mismatch || `${named.hexes} hexes`);
    check("no veiled hex's button contains a terrain word (#2138)", named.leak === "", named.leak || `${named.veiled} veiled`);
    await context.close();
  }

  // A piece placed mid-game lifts the veil for every seat. p0 and p1 sit at the table in two pages; p0 builds a path over a
  // socket on the hexes no piece touches yet. Both boards must drop the veil on exactly the hexes the path touches.
  {
    const a = await sit("FOGM", 1280, 720, false, 0), b = await sit("FOGM", 1280, 720, false, 1);
    // The page's own store holds p0's seat and the legal paths; its dispatch sends the build to the host like a tap would.
    const seat = await a.page.evaluate(() => { const g = window.__emberisle.getState(); return { state: { game: g.state, legal: g.legal } }; });
    const view = seat.state.game, veiledBefore = new Set(view.hexes.filter((h) => h.veiled).map((h) => h.id));
    const corner = new Map(view.vertices.map((v) => [v.id, v]));
    const reveals = (e) => (corner.get(e.va).hexes).filter((h) => corner.get(e.vb).hexes.includes(h));
    const pick = (seat.state.legal.path ?? []).map((id) => view.edges.find((e) => e.id === id)).find((e) => e && reveals(e).some((h) => veiledBefore.has(h)));
    check("a legal path would touch a veiled hex", !!pick, `${(seat.state.legal.path ?? []).length} legal paths`);
    if (pick) {
      const lifts = reveals(pick).filter((h) => veiledBefore.has(h));
      const stay = [...veiledBefore].filter((h) => !lifts.includes(h));
      const veilOf = (page) => page.evaluate(() => { const iso = window.__isle, s = window.__emberisle.getState().state, slab = iso.land.children.find((o) => o.isInstancedMesh && o.userData.fog && o.userData.ids); return { veiled: s.hexes.filter((h) => h.veiled).map((h) => h.id), fog: slab ? [...slab.userData.ids] : [], tokens: iso.land.children.filter((o) => o.userData?.token != null).map((o) => o.userData.hex), pips: Object.fromEntries(s.hexes.map((h) => [h.id, h.pip ?? null])) }; });
      const before = await Promise.all([veilOf(a.page), veilOf(b.page)]);
      check("before the build, the hexes the path will touch are veiled on both boards", before.every((v) => lifts.every((h) => v.veiled.includes(h) && v.fog.includes(h) && !v.tokens.includes(h))), `${lifts.join(", ")}`);
      const sent = await a.page.evaluate((id) => window.__emberisle.getState().dispatch({ type: "buildPath", edgeId: id }).ok, pick.id);
      check("p0's build is accepted", sent);
      // Poll on a timer, not on animation frames: a page busy drawing under software GL starves the default rAF polling.
      const settle = (page) => page.waitForFunction((ids) => { const s = window.__emberisle.getState().state; return ids.every((id) => !s.hexes.find((h) => h.id === id)?.veiled); }, lifts, { polling: 250, timeout: 60000 }).then(() => true, () => false);
      const settled = await Promise.all([settle(a.page), settle(b.page)]);
      await a.page.waitForTimeout(1500);
      const after = await Promise.all([veilOf(a.page), veilOf(b.page)]);
      for (const [i, who] of ["p0", "p1"].entries()) {
        const v = after[i];
        check(`${who}: the hexes the path touches lose their veil (${lifts.length})`, settled[i] && lifts.every((h) => !v.veiled.includes(h)), `${settled[i] ? "" : "the reveal did not reach the page in 60 s; "}still veiled: ${lifts.filter((h) => v.veiled.includes(h)).join(", ") || "none"}`);
        check(`${who}: the fog is gone from those hexes on the board`, lifts.every((h) => !v.fog.includes(h)), `fog on ${v.fog.length} hexes, was ${veiledBefore.size}`);
        check(`${who}: a revealed hex with a number gets its disc`, lifts.filter((h) => v.pips[h] != null).every((h) => v.tokens.includes(h)), `${lifts.filter((h) => v.pips[h] != null).length} numbered`);
        check(`${who}: every other veiled hex stays veiled, under fog`, stay.every((h) => v.veiled.includes(h) && v.fog.includes(h)) && v.veiled.length === stay.length, `${v.veiled.length} veiled, expected ${stay.length}`);
      }
      check("both boards show the same veil", [...after[0].veiled].sort() + "" === [...after[1].veiled].sort() + "");
    }
    await a.context.close(); await b.context.close();
  }

  // The lobby caption of a fog table, from a guest browser, at the phone's size.
  {
    const seat = await client({ name: "Ember", fog: "on", caps: ["expanded", "counter", "fog"] });
    assert.equal(seat.fog, "on", "a fog table opens");
    const context = await browser.newContext({ viewport: { width: 440, height: 956 }, deviceScaleFactor: 2, hasTouch: true, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`lobby: ${e.message}`));
    await page.goto(`${url()}&code=${seat.code}`);
    await page.getByRole("button", { name: `Join table ${seat.code}`, exact: true }).click();
    await page.getByTestId("lobby-card").waitFor();
    await page.waitForFunction(() => /Fog\son/.test(document.body.innerText));
    await page.waitForTimeout(500);
    const caps = await page.evaluate(() => [...document.querySelectorAll('[data-testid="lobby-caption"], .lobby-head-rule')].filter((el) => el.offsetParent !== null).map((el) => {
      // The words as laid out: the text of each line, from the range of every character.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), lines = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let i = 0; i < node.length; i++) {
          const r = document.createRange();
          r.setStart(node, i); r.setEnd(node, i + 1);
          const top = Math.round(r.getBoundingClientRect().top);
          if (!lines.length || lines.at(-1).top !== top) lines.push({ top, text: "" });
          lines.at(-1).text += node.data[i];
        }
      }
      return { text: el.innerText.replace(/\u00a0/g, " "), lines: lines.map((l) => l.text.replace(/\u00a0/g, " ").trim()), cut: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 };
    }));
    check("the lobby caption is shown", caps.length === 1, JSON.stringify(caps));
    check("the lobby caption reads whole at 440x956", caps.length === 1 && !caps[0].cut && /Wayfarer on/.test(caps[0].text) && /Fog on/.test(caps[0].text) && !caps[0].text.includes("\u2026"), JSON.stringify(caps));
    check("the caption breaks at the dot: Wayfarer on \u00b7 over Fog on", caps.length === 1 && caps[0].lines.length === 2 && caps[0].lines[0].endsWith("\u00b7") && caps[0].lines[1] === "Fog on", JSON.stringify(caps[0]?.lines));
    await page.screenshot({ path: path.join(shots, `lobby-caption-440x956-${tag}.png`) });
    // The break must not depend on the font: widen and narrow every glyph and the break is still after the dot.
    for (const spacing of ["-0.5px", "0.3px", "0.6px", "1px"]) {
      const lines = await page.evaluate((ls) => {
        const el = [...document.querySelectorAll('[data-testid="lobby-caption"]')].find((e) => e.offsetParent !== null);
        el.style.letterSpacing = ls;
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), out = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.length; i++) {
            const r = document.createRange();
            r.setStart(node, i); r.setEnd(node, i + 1);
            const top = Math.round(r.getBoundingClientRect().top);
            if (!out.length || out.at(-1).top !== top) out.push({ top, text: "" });
            out.at(-1).text += node.data[i];
          }
        }
        el.style.letterSpacing = "";
        return out.map((l) => l.text.replace(/\u00a0/g, " ").trim());
      }, spacing);
      check(`the caption still breaks at the dot with letter-spacing ${spacing}`, lines.length === 2 && lines[0].endsWith("\u00b7") && lines[1] === "Fog on", JSON.stringify(lines));
    }
    await context.close();
  }

  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  for (const ws of sockets) ws.terminate();
  await Promise.race([Promise.allSettled([browser?.close(), vite?.close()]), wait(10000)]);
}
// The host child, vite's watchers and the sockets can keep the loop alive (CI sat on this until its 30 minute limit): leave now.
const done = fails.length ? 1 : 0;
console.log(done ? `fog-board-prove: ${fails.length} failed: ${fails.join("; ")}` : "fog-board-prove: ok");
process.exit(done);
