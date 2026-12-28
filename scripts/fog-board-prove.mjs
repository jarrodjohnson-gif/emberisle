// #2121: fog of war Option A on the board. At a fog table, every veiled hex (#2120: no terrain, no pip) is painted as fog in
// the palette's own colours, with no number disc; a revealed hex is the real land, with its disc. Against a real host and a
// real page, rejoined as p0 at a mid-game table:
// 1. Fog stands on exactly the veiled hexes, in the sky colour (palette.ts LIGHT.sky), and the look builds no ground under it.
// 2. No number disc sits on a veiled hex; every revealed hex with a number has its disc and its ground.
// 3. An opponent's outpost is drawn, standing on land its pieces revealed for every seat (one shared veil, #2124).
// 4. The wayfarer stands on a veiled hex, in view, and the fog under him dulls like any other hex.
// 5. The wayfarer list never calls a veiled hex "Wastes": it says "Unknown land".
// 6. The lobby caption of a fog table reads whole ("Wayfarer on · Fog on") at 440x956, not cut with an ellipsis; at 320x568,
//    375x667 and 390x844 (#2215) it and a plain table's "Wayfarer on" read whole, and every lobby control stays 44x44 px in the safe rect.
// 7. A piece placed mid-game lifts the veil for every seat (#2127): p0 builds a path on a fog table; the hexes it touches lose
//    their veil, fog and (where numbered) gain a disc on the boards of both p0 and p1; the rest stay veiled.
// Pictures (device scale factor 2) go to FOG_SHOTS (default test-results): the fog table at 1280x720 and 852x393, and the
// lobby caption at 440x956, 320x568, 375x667 and 390x844. FOG_TAG (default "after") is in each name, so a run on the base branch can be kept beside this one.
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
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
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
    // Each opponent's outpost by its corner: whether a piece with something to draw stands there, in view.
    oppPieces: state.vertices.filter((v) => v.building && v.building.playerId !== state.you).map((v) => {
      const piece = iso.pieces.children.find((o) => o.userData.key === `v:${v.id}`);
      let meshes = 0;
      piece?.traverseVisible((o) => { if (o.isMesh && o.geometry.attributes.position.count > 0) meshes++; });
      return { id: v.id, off: piece ? Math.hypot(piece.position.x - v.x, piece.position.z - v.z) : null, meshes: iso.pieces.visible ? meshes : 0 };
    }),
  };
});

try {
  mkdirSync(shots, { recursive: true });
  for (const r of [room, rob, mid]) writeFileSync(path.join(dir, `${r.code}.json`), JSON.stringify(r));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", OPEN_CAP: "100", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), SAVE_MS: "20", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", TURN_MS: "600000", ACT_CAP: "1000", ACT_RATE: "1000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hostPort = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: port !== 0 }, logLevel: "error" });
  await vite.listen();
  port = vite.httpServer.address().port;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  // #2543: the board has drawn the store's veil: the fog slab stands on exactly the hexes the store holds veiled (the value the
  // checks read through veilOf and readBoard). Polls on a timer (software GL starves rAF polling), 10 s at most; on a timeout
  // the checks that follow report what the board shows.
  const fogDrawn = (page) => page.waitForFunction(() => {
    const iso = window.__isle, s = window.__emberisle?.getState().state;
    const slab = iso?.land.children.find((o) => o.isInstancedMesh && o.userData.fog && o.userData.ids);
    return !!s && [...(slab?.userData.ids ?? [])].sort() + "" === s.hexes.filter((h) => h.veiled).map((h) => h.id).sort() + "";
  }, null, { polling: 250, timeout: 10000 }).then(() => true, () => false);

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
    await fogDrawn(page);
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
    check(`${t}: each of the opponents' three outposts is drawn on its own corner`, b.oppPieces.length === 3 && b.oppPieces.every((p) => p.meshes > 0 && p.off < 0.01), JSON.stringify(b.oppPieces));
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
    // #2138: compare each wayfarer button against its hex in state, and verify veiled hexes never leak terrain words.
    const perHex = await page.evaluate(async () => {
      const { TERRAIN_LABEL } = await import("/src/lib/game/types.ts");
      const g = window.__emberisle.getState(), s = g.state, listed = g.highlights().hexes;
      const actual = [...document.querySelectorAll('[data-testid="place-list"] button')].map((b) => b.textContent?.trim() ?? "");
      const byId = new Map(s.hexes.map((h) => [h.id, h]));
      const expectedHexes = s.hexes.filter((h) => h.id !== s.robberHex);
      const base = (h) => (h.veiled ? "Unknown land" : h.terrain === "waste" ? "Wastes" : `${h.pip} ${TERRAIN_LABEL[h.terrain]}`);
      const strip = (t) => t.replace(/, (?:center|south-east|south-west|north-east|north-west|north|south|east|west)(?: \d+)?$/, "");
      let mismatch = null;
      if (listed.length !== expectedHexes.length || actual.length !== listed.length) {
        mismatch = `listed ${listed.length}, buttons ${actual.length}, expected ${expectedHexes.length}`;
      } else {
        for (let i = 0; i < listed.length; i++) {
          const h = byId.get(listed[i]);
          const exp = h ? base(h) : "missing";
          if (!h || h.id === s.robberHex || strip(actual[i]) !== exp) {
            mismatch = `hex ${listed[i]}: got "${actual[i]}", expected "${exp}"`;
            break;
          }
        }
        if (!mismatch) {
          const expSorted = expectedHexes.map(base).sort(), actSorted = actual.map(strip).sort();
          const k = expSorted.findIndex((v, i) => actSorted[i] !== v);
          if (k !== -1) mismatch = `sorted[${k}]: got "${actSorted[k]}", expected "${expSorted[k]}"`;
        }
      }
      const terrainWord = /\b(grain|timber|clay|wool|ore|forest|hills|pasture|fields|mountains|wastes)\b/i;
      let leak = null;
      for (let i = 0; i < listed.length; i++) {
        const h = byId.get(listed[i]);
        if (h?.veiled && terrainWord.test(actual[i] ?? "")) {
          leak = `hex ${h.id}: "${actual[i]}"`;
          break;
        }
      }
      return { count: listed.length, mismatch, leak };
    });
    check("every wayfarer button matches its hex name (#2138)", !perHex.mismatch, perHex.mismatch ?? `${perHex.count} hexes matched`);
    check("no veiled wayfarer button contains a terrain word (#2138)", !perHex.leak, perHex.leak ?? "none");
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
      // #2144: count the sea life's resets across the reveal, with a visit tally it would lose to one.
      await a.page.evaluate(() => { const sea = window.__isle.oceanLife, reset = sea.reset.bind(sea); window.__seaResets = 0; sea.visits = 7; sea.reset = (seed) => { window.__seaResets++; reset(seed); }; });
      const sent = await a.page.evaluate((id) => window.__emberisle.getState().dispatch({ type: "buildPath", edgeId: id }).ok, pick.id);
      check("p0's build is accepted", sent);
      // Poll on a timer, not on animation frames: a page busy drawing under software GL starves the default rAF polling.
      const settle = (page) => page.waitForFunction((ids) => { const s = window.__emberisle.getState().state; return ids.every((id) => !s.hexes.find((h) => h.id === id)?.veiled); }, lifts, { polling: 250, timeout: 60000 }).then(() => true, () => false);
      const settled = await Promise.all([settle(a.page), settle(b.page)]);
      await Promise.all([fogDrawn(a.page), fogDrawn(b.page)]);
      const after = await Promise.all([veilOf(a.page), veilOf(b.page)]);
      for (const [i, who] of ["p0", "p1"].entries()) {
        const v = after[i];
        check(`${who}: the hexes the path touches lose their veil (${lifts.length})`, settled[i] && lifts.every((h) => !v.veiled.includes(h)), `${settled[i] ? "" : "the reveal did not reach the page in 60 s; "}still veiled: ${lifts.filter((h) => v.veiled.includes(h)).join(", ") || "none"}`);
        check(`${who}: the fog is gone from those hexes on the board`, lifts.every((h) => !v.fog.includes(h)), `fog on ${v.fog.length} hexes, was ${veiledBefore.size}`);
        check(`${who}: a revealed hex with a number gets its disc`, lifts.filter((h) => v.pips[h] != null).every((h) => v.tokens.includes(h)), `${lifts.filter((h) => v.pips[h] != null).length} numbered`);
        check(`${who}: every other veiled hex stays veiled, under fog`, stay.every((h) => v.veiled.includes(h) && v.fog.includes(h)) && v.veiled.length === stay.length, `${v.veiled.length} veiled, expected ${stay.length}`);
      }
      check("both boards show the same veil", [...after[0].veiled].sort() + "" === [...after[1].veiled].sort() + "");
      const sea = await a.page.evaluate(() => ({ resets: window.__seaResets, visits: window.__isle.oceanLife.snapshot().visits }));
      check("the reveal does not reset the sea life (#2144)", sea.resets === 0 && sea.visits >= 7, `${sea.resets} resets, ${sea.visits} visits`);
      // A new deal: its docks are dealt differently (so it seeds differently) and its land reads differently (so the land is
      // rebuilt). Read in the same task, before the page redraws its own state.
      const dealt = await a.page.evaluate(() => {
        const g = window.__emberisle.getState(), s = g.state, open = s.hexes.find((h) => !h.veiled && h.pip != null);
        const next = {
          ...s,
          hexes: s.hexes.map((h) => (h === open ? { ...h, pip: h.pip === 2 ? 3 : 2 } : h)),
          vertices: s.vertices.map((v) => (v.harbor ? { ...v, harbor: v.harbor === "any" ? "ore" : "any" } : v)),
        };
        window.__seaResets = 0;
        window.__isle.setBoard(next, g.highlights(), false);
        return window.__seaResets;
      });
      check("a new deal resets the sea life once (#2144)", dealt === 1, `${dealt} resets`);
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
    const read = () => page.evaluate(() => [...document.querySelectorAll('[data-testid="lobby-caption"], .lobby-head-rule')].filter((el) => el.offsetParent !== null).map((el) => {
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
    let caps = await read();
    check("the lobby caption reads whole at 440x956", caps.length === 1 && !caps[0].cut && /Wayfarer on/.test(caps[0].text) && /Fog on/.test(caps[0].text) && !caps[0].text.includes("\u2026"), JSON.stringify(caps));
    await page.screenshot({ path: path.join(shots, `lobby-caption-440x956-${tag}.png`) });
    // 740 px tall is the tallest screen whose caption sits beside the tabs, where it breaks (docs/design/calm-screens.md).
    await page.setViewportSize({ width: 440, height: 740 });
    await page.waitForFunction(() => !document.querySelector(".lobby-layout.rows"));
    caps = await read();
    check("the lobby caption reads whole at 440x740", caps.length === 1 && !caps[0].cut && /Wayfarer on/.test(caps[0].text) && /Fog on/.test(caps[0].text) && !caps[0].text.includes("\u2026"), JSON.stringify(caps));
    check("the lobby caption is shown", caps.length === 1, JSON.stringify(caps));
    check("the caption breaks at the dot: Wayfarer on \u00b7 over Fog on", caps.length === 1 && caps[0].lines.length === 2 && caps[0].lines[0].endsWith("\u00b7") && caps[0].lines[1] === "Fog on", JSON.stringify(caps[0]?.lines));
    await page.screenshot({ path: path.join(shots, `lobby-caption-440x740-${tag}.png`) });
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

  // #2215: on upright phones under 440 px the tab row left the caption 17-67 px for an 85 px line, and the row's clip cut it.
  // A fog table's caption and a plain table's ("Wayfarer on") read whole on both tabs at each size, with the insets of that phone,
  // on a line of their own; the card does not scroll, and every visible lobby control stays at least 44x44 px and in the safe rect.
  for (const [w, h, insets] of [[320, 568, { top: 20, right: 0, bottom: 0, left: 0 }], [375, 667, { top: 20, right: 0, bottom: 0, left: 0 }], [390, 740, { top: 47, right: 0, bottom: 34, left: 0 }], [390, 844, { top: 47, right: 0, bottom: 34, left: 0 }], [440, 956, { top: 62, right: 0, bottom: 34, left: 0 }]]) {
    for (const fog of ["on", "off"]) {
      const seat = await client({ name: "Ember", ...(fog === "on" ? { fog } : {}), caps: ["expanded", "counter", "fog"] });
      const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, hasTouch: true, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`lobby ${w}x${h}: ${e.message}`));
      const cdp = await context.newCDPSession(page);
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
      await page.goto(`${url()}&code=${seat.code}`);
      await page.getByRole("button", { name: `Join table ${seat.code}`, exact: true }).click();
      await page.getByTestId("lobby-card").waitFor();
      await page.waitForFunction(() => /Wayfarer\son/.test(document.querySelector('[data-testid="lobby-caption"]')?.innerText ?? ""));
      await page.waitForTimeout(500);
      const read = () => page.evaluate((insets) => {
        const el = [...document.querySelectorAll('[data-testid="lobby-caption"], .lobby-head-rule')].filter((e) => e.checkVisibility());
        if (el.length !== 1) return { shown: el.length };
        // Each line as laid out, and whether every character's box lies inside every box that clips it.
        const clipsOf = (n) => { const out = []; for (let p = n.parentElement; p; p = p.parentElement) if (getComputedStyle(p).overflowX !== "visible" || getComputedStyle(p).clipPath !== "none") out.push(p.getBoundingClientRect()); return out; };
        const clips = clipsOf(el[0]);
        const walker = document.createTreeWalker(el[0], NodeFilter.SHOW_TEXT), lines = [];
        let cut = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          for (let i = 0; i < node.length; i++) {
            const r = document.createRange();
            r.setStart(node, i); r.setEnd(node, i + 1);
            const b = r.getBoundingClientRect();
            if (clips.some((c) => b.left < c.left - 0.5 || b.right > c.right + 0.5 || b.top < c.top - 0.5 || b.bottom > c.bottom + 0.5)) cut++;
            if (!lines.length || lines.at(-1).top !== Math.round(b.top)) lines.push({ top: Math.round(b.top), text: "" });
            lines.at(-1).text += node.data[i];
          }
        }
        const box = { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom }, card = document.querySelector('[data-testid="lobby-card"]');
        const small = [], outside = [];
        for (const n of card.querySelectorAll("button, a, input, [role='tab']")) {
          if (!n.checkVisibility()) continue;
          const r = n.getBoundingClientRect(), name = (n.getAttribute("aria-label") || n.textContent.trim() || n.tagName).slice(0, 30);
          // The part a player can see: a scroller (the emoji row, the card itself) clips the rest away.
          const v = clipsOf(n).reduce((a, c) => ({ left: Math.max(a.left, c.left), top: Math.max(a.top, c.top), right: Math.min(a.right, c.right), bottom: Math.min(a.bottom, c.bottom) }), r);
          if (v.right - v.left < 1 || v.bottom - v.top < 1) continue;
          if (r.width < 44 - 0.5 || r.height < 44 - 0.5) small.push(`${name} ${Math.round(r.width)}x${Math.round(r.height)}`);
          if (v.left < box.l - 0.5 || v.right > box.r + 0.5 || v.top < box.t - 0.5 || v.bottom > box.b + 0.5) outside.push(`${name} ${Math.round(v.left)},${Math.round(v.top)}-${Math.round(v.right)},${Math.round(v.bottom)}`);
        }
        // Where the caption sits: on its own line it is flush with the Table tab, 4 px under the tab row (look check, Fable 5.2).
        const c = el[0].getBoundingClientRect(), tab = document.querySelector('.lm [role="tab"]').getBoundingClientRect(), cover = document.querySelector(".lobby-layout-cover");
        const log = document.querySelector('[data-testid="chat-log"]');
        const place = { own: c.top >= tab.bottom, left: +(c.left - tab.left).toFixed(1), below: +(c.top - tab.bottom).toFixed(1), height: Math.round(c.height) };
        // Over 740 px tall it sits under the ready count, flush with it (docs/design/calm-screens.md).
        const ready = document.querySelector("#lobby-status").getBoundingClientRect(), win = document.querySelector('[data-testid="victory-target"]').getBoundingClientRect();
        const foot = { left: +(c.left - ready.left).toFixed(1), below: +(c.top - ready.bottom).toFixed(1), clear: win.left - c.right >= 8 };
        return { shown: 1, text: el[0].innerText.replace(/\u00a0/g, " "), lines: lines.map((l) => l.text.replace(/\u00a0/g, " ").trim()), cut, small, outside, place, foot, scroll: cover.scrollHeight - cover.clientHeight, log: log && log.clientHeight };
      }, insets);
      for (const tab of ["Table", "Play games"]) {
        if (tab === "Play games") { await page.getByRole("tab", { name: "Play games", exact: true }).click(); await page.locator(".lobby-layout .ly").waitFor(); await page.waitForTimeout(500); }
        const m = await read(), at = `${w}x${h}, fog ${fog}, ${tab}`;
        // On a line of its own a fog caption fits on one line; beside the tabs it breaks at the dot, as at 440x956.
        const want = fog === "on" ? [["Wayfarer on \u00b7 Fog on"], ["Wayfarer on \u00b7", "Fog on"]] : [["Wayfarer on"]];
        check(`${at}: the lobby caption reads whole, uncut`, m.shown === 1 && m.cut === 0 && !m.text.includes("\u2026") && want.some((x) => JSON.stringify(m.lines) === JSON.stringify(x)), JSON.stringify(m));
        // A dropped link adds its status there. The caption stays whole on one line, and the status goes beside it or under it.
        if (h > 740) {
          await page.evaluate(() => window.__emberisle.setState({ connectionHealth: { status: "Reconnecting", rtt: null } }));
          await page.getByTestId("connection-status").waitFor();
          for (const [rw, rh] of [[341, 741], [360, 780], [w, h]]) {
            await page.setViewportSize({ width: rw, height: rh });
            await page.waitForTimeout(100);
            const r = await read(), s = await page.evaluate(() => {
              const box = (q) => document.querySelector(q).getBoundingClientRect(), c = box('[data-testid="lobby-caption"]'), t = box('[data-testid="connection-status"]'), v = box('[data-testid="victory-target"]'), b = box(".lobby-action-buttons");
              return { apart: t.left >= c.right + 7.5 || t.top >= c.bottom - 0.5, clear: v.left - Math.max(c.right, t.right) >= 8, above: b.top - t.bottom >= 0 };
            });
            check(`${at}, Reconnecting at ${rw}x${rh}: the caption is whole on one line, and the status is clear of it, of Win at and of the buttons`, r.shown === 1 && r.cut === 0 && r.lines.length === 1 && s.apart && s.clear && s.above, JSON.stringify({ lines: r.lines, cut: r.cut, ...s }));
          }
          await page.evaluate(() => window.__emberisle.setState({ connectionHealth: { status: "Reachable", rtt: 20 } }));
          await page.getByTestId("connection-status").waitFor({ state: "detached" });
        }
        if (h > 740) check(`${at}: the caption is one line under the ready count, flush with it and clear of Win at`, m.shown === 1 && m.lines.length === 1 && Math.abs(m.foot.left) <= 0.5 && Math.abs(m.foot.below - 3) <= 0.5 && m.foot.clear && m.place.height === 18, JSON.stringify({ place: m.place, foot: m.foot }));
        else
          check(`${at}: the caption has its own line, flush with the Table tab and 4 px under the tabs`, m.shown === 1 && m.place.own && Math.abs(m.place.left) <= 0.5 && Math.abs(m.place.below - 4) <= 0.5 && m.place.height === 18, JSON.stringify(m.place));
        check(`${at}: every visible lobby control is at least 44x44 px and inside the safe rect`, m.shown === 1 && !m.small.length && !m.outside.length, JSON.stringify({ small: m.small, outside: m.outside }));
        // Play games at 320x568 under a 20 px status bar: main already scrolls the card 8 px there (its games row keeps a 218 px floor
        // for an open game). The caption's line takes its 22 px from that floor, so the scroll stays main's 8 px and grows no further.
        const already = tab === "Play games" && w === 320 && insets.top === 20 ? 8 : 0;
        check(`${at}: the card does not scroll${already ? ` past main's ${already} px` : ""}`, m.scroll <= already, `${m.scroll} px`);
        if (tab === "Table") check(`${at}: the chat log keeps at least one 22 px line`, m.log >= 22, `${m.log} px`);
        if (fog === "on") await page.screenshot({ path: path.join(shots, `lobby-caption-${w}x${h}-${tab === "Table" ? "" : "games-"}${tag}.png`) });
      }
      await context.close();
    }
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
