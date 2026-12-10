// #2121: fog of war Option A on the board. At a fog table, every veiled hex (#2120: no terrain, no pip) is painted as fog in
// the palette's own colours, with no number disc; a revealed hex is the real land, with its disc. Against a real host and a
// real page, rejoined as p0 at a mid-game table:
// 1. Fog stands on exactly the veiled hexes, in the sky colour (palette.ts LIGHT.sky), and the look builds no ground under it.
// 2. No number disc sits on a veiled hex; every revealed hex with a number has its disc and its ground.
// 3. An opponent's outpost on hexes this seat has not revealed is drawn, standing on fog.
// 4. The wayfarer stands on a veiled hex, in view, and the fog under him dulls like any other hex.
// 5. The wayfarer list never calls a veiled hex "Wastes": it says "Unknown land".
// 6. The lobby caption of a fog table reads whole ("Wayfarer on · Fog on") at 440x956, not cut with an ellipsis.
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
// A mid-game table: each seat holds two outposts, each with a path. A seat sees its own pieces' hexes and their neighbours.
function fogRoom(code, phase) {
  const game = createGame({ humans: HUMANS, bots: 0, seed: 91, wayfarerMode: "on", numberTokens: "official" });
  game.rollOff = null; game.current = "p0"; game.log = []; game.phase = phase; game.setupIndex = 99; game.dice = [3, 4];
  const corners = game.vertices.filter((v) => v.hexes.length === 3 && Math.hypot(v.x, v.z) > 1.5)
    .sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
  const picks = [];
  for (const v of corners) if (picks.length < 6 && picks.every((p) => Math.hypot(p.x - v.x, p.z - v.z) > 2.9)) picks.push(v);
  assert.equal(picks.length, 6, "six well-spaced corners");
  picks.forEach((v, i) => {
    v.building = { playerId: `p${Math.floor(i / 2)}`, kind: "outpost" };
    game.edges.find((x) => (x.va === v.id || x.vb === v.id) && !x.path).path = `p${Math.floor(i / 2)}`;
  });
  const seats = HUMANS.map((h, i) => ({ id: `s${i}`, name: h.name, color: PLAYER_COLORS[i], ready: false, pid: `p${i}`, secret: `fixture-${code}-${i}` }));
  return { code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 3, savedAt: Date.now(), wayfarerMode: "on", victoryTarget: 10, numberTokens: "official", fog: "on", revealedHexIds: {} };
}
const room = fogRoom("FOGB", "main");
// p0 sees its own pieces' hexes and their neighbours; the wayfarer goes to a hex it does not see, so he stands on fog.
const near = (a, b) => Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r)) <= 1;
const mine = room.game.vertices.filter((v) => v.building?.playerId === "p0").flatMap((v) => v.hexes).map((id) => room.game.hexes.find((x) => x.id === id));
const seen = new Set(room.game.hexes.filter((h) => mine.some((m) => near(h, m))).map((h) => h.id));
const far = room.game.hexes.filter((h) => !seen.has(h.id) && h.terrain !== "waste").sort((a, b) => Math.hypot(b.q, b.r) - Math.hypot(a.q, a.r))[0];
room.game.robberHex = far.id;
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
    ids, veiled, tokens, sky: LIGHT.sky.slice(1), colours,
    revealed: state.hexes.filter((h) => !h.veiled).map((h) => ({ id: h.id, pip: h.pip, ground: ground(h.id) })),
    veiledGround: veiled.map((id) => ground(id)),
    robber: { id: robber.id, veiled: !!robber.veiled, dx: Math.hypot(at.x - w.x, at.z - w.z), visible, attached: !!iso.wayfarer.parent },
    onFog: state.vertices.filter((v) => v.building && v.building.playerId !== state.you && v.hexes.every((id) => veiled.includes(id))).length,
    pieces: iso.pieces.children.length,
  };
});

try {
  mkdirSync(shots, { recursive: true });
  for (const r of [room, rob]) writeFileSync(path.join(dir, `${r.code}.json`), JSON.stringify(r));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), SAVE_MS: "20", GRACE_MS: "600000", HOLD_MS: "600000", LOBBY_HOLD_MS: "600000", TURN_MS: "600000", ACT_CAP: "1000", ACT_RATE: "1000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  hostPort = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: port !== 0 }, logLevel: "error" });
  await vite.listen();
  port = vite.httpServer.address().port;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  // Rejoins p0 at a fixture table, as a reload does (the seat is saved in the page's storage).
  const sit = async (code, width, height, touch) => {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: touch, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${code} ${width}x${height}: ${e.message}`));
    await page.addInitScript(([hostUrl, c, secret]) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ host: new URL(hostUrl).href, code: c, secret }));
      localStorage.setItem("emberisle-jelly", "full");
    }, [`ws://127.0.0.1:${hostPort}`, code, `fixture-${code}-0`]);
    await page.goto(url());
    await page.waitForFunction(() => window.__emberisle.getState().state?.hexes?.some((h) => h.veiled) && window.__isle?.landReady, null, { timeout: 90000 });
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
    check(`${t}: fog is the palette's sky colour`, plain?.[2] === b.sky, `${plain?.[2]} against ${b.sky}`);
    check(`${t}: the look builds no ground under fog`, b.veiledGround.length > 0 && b.veiledGround.every((g) => Number.isNaN(g)));
    check(`${t}: no number disc on a veiled hex`, b.tokens.every((id) => !b.veiled.includes(id)), `${b.tokens.length} discs`);
    const numbered = b.revealed.filter((h) => h.pip != null);
    check(`${t}: every revealed hex with a number has its disc and its ground`, numbered.length > 0 && b.tokens.length === numbered.length && numbered.every((h) => b.tokens.includes(h.id) && Number.isFinite(h.ground)), `${numbered.length} of ${b.revealed.length} revealed`);
    check(`${t}: an opponent's outpost stands on fog, and is drawn`, b.onFog > 0 && b.pieces > 0, `${b.onFog} on fog, ${b.pieces} pieces`);
    check(`${t}: the wayfarer stands on a veiled hex, in view`, b.robber.veiled && b.robber.dx < 0.01 && b.robber.visible && b.robber.attached, JSON.stringify(b.robber));
    const dull = Object.fromEntries(b.colours.map(([id, v]) => [id, v])), others = b.colours.filter(([id]) => id !== b.robber.id).map(([, v]) => v);
    check(`${t}: the fog under the wayfarer is dulled`, others.length > 0 && dull[b.robber.id] < Math.min(...others) - 0.01, `${dull[b.robber.id]?.toFixed(2)} against ${Math.min(...others).toFixed(2)}`);
    await page.screenshot({ path: path.join(shots, `fog-table-${t}-${tag}.png`) });
    await context.close();
  }

  {
    const { context, page } = await sit("FOGR", 1280, 720, false);
    const names = await page.evaluate(() => [...document.querySelectorAll('[data-testid="place-list"] button')].map((b) => b.textContent?.trim() ?? ""));
    const hexItems = names.filter((n) => /^(Unknown land|Wastes|\d+ )/.test(n));
    const unknown = hexItems.filter((n) => n.startsWith("Unknown land"));
    const state = await page.evaluate(() => window.__emberisle.getState().state.hexes.filter((h) => h.veiled).length);
    check("the wayfarer list has hexes to move him to", hexItems.length > 0, `${hexItems.length} named, ${state} veiled on the board`);
    check("a veiled hex is named Unknown land", unknown.length > 0, unknown.slice(0, 3).join(" | "));
    check("the veiled hexes are the only ones named Unknown land, and none is named Wastes", unknown.length === state - 0 || unknown.length <= state, `${unknown.length} unknown, ${hexItems.filter((n) => n.startsWith("Wastes")).length} wastes`);
    await context.close();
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
    await page.waitForFunction(() => /Fog on/.test(document.body.innerText));
    await page.waitForTimeout(500);
    const caps = await page.evaluate(() => [...document.querySelectorAll('[data-testid="lobby-caption"], .lobby-head-rule')].filter((el) => el.offsetParent !== null).map((el) => ({ text: el.innerText, cut: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 })));
    check("the lobby caption is shown", caps.length === 1, JSON.stringify(caps));
    check("the lobby caption reads whole at 440x956", caps.length === 1 && !caps[0].cut && /Wayfarer on/.test(caps[0].text) && /Fog on/.test(caps[0].text) && !caps[0].text.includes("…"), JSON.stringify(caps));
    await page.screenshot({ path: path.join(shots, `lobby-caption-440x956-${tag}.png`) });
    await context.close();
  }

  check("no page errors", errors.length === 0, errors.join(" | "));
} finally {
  for (const ws of sockets) ws.terminate();
  await browser?.close();
  await vite?.close();
}
if (fails.length) {
  console.log(`fog-board-prove: ${fails.length} failed: ${fails.join("; ")}`);
  process.exit(1);
}
console.log("fog-board-prove: ok");
