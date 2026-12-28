// #3088: an update in the middle of an online game. Builds the game twice with the real vite.config.ts, as `npm run night`
// does, into a temp folder inside the project. A phone page (390x844) takes its seat in a saved online game on the first
// build. It has not opened the game log yet, and its early fetch of the sheets (How to play, trade) was lost. Then the host stops, the second build replaces
// the first, and the host starts again. The page reconnects by itself without reloading, and How to play, the game log and
// the trade sheet all open, from scripts the new build does not have.
// Run: npm run update-open-page-prove
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { chromium } from "./proof-browser.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Inside the project (test-results/ is not in git): a build outside it keeps no earlier build.
mkdirSync(path.join(ROOT, "test-results"), { recursive: true });
const TEMP = mkdtempSync(path.join(ROOT, "test-results", "update-open-page-"));
const DIST = path.join(TEMP, "dist");
const ROOMS_DIR = path.join(TEMP, "rooms");
let host = null;
process.on("exit", () => {
  host?.kill("SIGKILL");
  rmSync(TEMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

let bad = 0;
const check = (line, ok) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) bad += 1;
};
const scripts = () => readdirSync(path.join(DIST, "assets")).filter((n) => n.endsWith(".js"));
const buildGame = async () => {
  await build({ root: ROOT, logLevel: "error", build: { outDir: DIST, emptyOutDir: true } });
  return scripts();
};

// A saved table at Ember's own main turn, where Trade is on the tray. Sage and Rook are away and their seats are held.
const SEAT = { code: "UPD7", secret: "e".repeat(32) };
{
  const shape = Number(/^const ROOM_SHAPE = (\d+);/m.exec(readFileSync(path.join(ROOT, "server/host.mjs"), "utf8"))?.[1]);
  if (!shape) throw new Error("could not read ROOM_SHAPE from server/host.mjs");
  let game = createGame({ humans: ["Ember", "Sage", "Rook"].map((name) => ({ name })), bots: 0, seed: 7 });
  const me = game.players[0].id;
  for (let n = 0; !(game.phase === "main" && game.current === me); n++) {
    if (n > 2000) throw new Error("the game never reached Ember's main turn");
    const pid = game.phase === "discard" ? Object.keys(game.discardNeeded)[0] : game.current;
    game = applyAction(game, pid, chooseBotAction(game, pid) ?? { type: "endTurn" }).state;
  }
  // The roll-off can put another seat first, so Ember is found by id.
  const order = [...game.players].sort((a, b) => Number(b.id === me) - Number(a.id === me));
  const seats = order.map((pl, n) => ({ id: `s${n}`, name: pl.name, color: pl.color, ready: true, pid: pl.id, secret: n === 0 ? SEAT.secret : String(n).repeat(32) }));
  mkdirSync(ROOMS_DIR);
  writeFileSync(path.join(ROOMS_DIR, `${SEAT.code}.json`), JSON.stringify({ code: SEAT.code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape, savedAt: Date.now() }));
}

async function startHost(port) {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: path.join(ROOT, "server"),
    // Wide limits: neither the turn clock nor a bot may move while this runs.
    env: { ...process.env, PORT: String(port), DIST, ROOMS_DIR, RESULTS_DIR: path.join(TEMP, "results"), PROFILES_DIR: path.join(TEMP, "profiles"), GRACE_MS: "600000", TURN_MS: "600000" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  return new Promise((resolve, reject) => {
    host.once("exit", (code) => reject(new Error(`host exited (${code})`)));
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
  });
}
async function stopHost() {
  host.removeAllListeners("exit");
  host.kill();
  await once(host, "exit");
}

const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const first = await buildGame();
  const port = await startHost(0);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30_000);
  const asked = [];
  let loads = 0;
  page.on("load", () => loads++);
  page.on("response", (res) => {
    const name = /\/assets\/([^/?]+\.js)/.exec(res.url())?.[1];
    if (name) asked.push({ name, status: res.status() });
  });
  // The table fetches the sheets as it starts. Until the update that request is lost, as on a bad connection.
  // It is lost only once the game is up: a title that loses one reloads itself, which is not this proof's case.
  let lost = 0;
  let updated = false;
  let gameUp;
  const up = new Promise((r) => (gameUp = r));
  await page.route(/\/assets\/sheets-[\w-]{8}\.js/, async (route) => {
    if (updated) return route.continue();
    await up;
    lost += 1;
    return route.abort("failed");
  });
  await page.addInitScript((s) => {
    localStorage.setItem("emberisle-name", "Ember");
    localStorage.setItem("emberisle-seat", JSON.stringify(s));
  }, SEAT);
  await page.goto(`http://127.0.0.1:${port}/`);
  const inGame = () => page.waitForFunction(() => {
    const s = window.__emberisle?.getState();
    return s?.screen === "play" && s.state?.phase === "main" && s.state.current === s.localId;
  });
  await inGame();
  gameUp();
  await page.getByRole("button", { name: "Trade", exact: true }).waitFor();
  // The last scripts the table itself asks for.
  await page.waitForLoadState("networkidle");
  const before = new Set(asked.map((a) => a.name));
  const later = ["sheets", "GameLog"].map((n) => first.find((f) => f.startsWith(`${n}-`)));
  check(`the page is in its game on build 1 with ${before.size} scripts, and does not have ${later.join(" or ")}`, lost > 0 && later.every((n) => n && !before.has(n)));

  await stopHost();
  updated = true;
  const second = await buildGame();
  check(`build 2 replaced build 1: ${second.length} scripts, neither of those two among them`, later.every((n) => !second.includes(n)));
  // The page dials again by itself, and the new host gives it its seat back.
  let welcomed;
  const seated = new Promise((r) => (welcomed = r));
  page.on("websocket", (ws) => ws.on("framereceived", (f) => String(f.payload).includes('"type":"welcome"') && welcomed(true)));
  await startHost(port);
  const back = await Promise.race([seated, new Promise((r) => setTimeout(r, 60_000, false))]);
  await inGame();
  check("the page took its seat again without reloading", back && loads === 1);

  const opens = async (what, press, dialog) => {
    let ok = true;
    try {
      await press();
      await dialog.waitFor({ timeout: 10_000 });
      await dialog.getByRole("button", { name: "Close" }).first().click();
      await dialog.waitFor({ state: "detached", timeout: 10_000 });
    } catch (e) {
      ok = false;
      console.log(`     ${String(e).split("\n")[0]}`);
    }
    check(`${what} opens and closes`, ok);
  };
  const menu = (row) => async () => {
    await page.getByRole("button", { name: "Table menu", exact: true }).click();
    await page.getByRole("dialog", { name: "Table menu" }).getByRole("button", { name: row }).click();
  };
  await opens("How to play", menu("How to play"), page.getByRole("dialog", { name: "How to play" }));
  await opens("the game log", menu("Game log"), page.getByTestId("game-log"));
  await opens("the trade sheet", () => page.getByRole("button", { name: "Trade", exact: true }).click(), page.locator('[role="dialog"][aria-labelledby="trade-title"]'));

  const after = asked.filter((a) => !before.has(a.name));
  const answers = later.map((n) => `${n} ${after.filter((a) => a.name === n).map((a) => a.status).join("/") || "not asked for"}`);
  check(`those scripts came from the host after the update: ${answers.join(", ")}`, later.every((n) => after.some((a) => a.name === n && a.status === 200)));
  check(`no script was refused, and the page never reloaded: ${after.filter((a) => a.status >= 400).map((a) => a.name).join(", ") || "none"}`, after.every((a) => a.status < 400) && loads === 1);

  // A page opened now is the new build.
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  check("a page opened now gets build 2", second.some((n) => n.startsWith("index-") && html.includes(n)) && !first.some((n) => n.startsWith("index-") && html.includes(n)));
} catch (e) {
  console.error(e);
  bad += 1;
} finally {
  await browser.close();
  await stopHost().catch(() => {});
}
console.log(bad ? `update-open-page-prove: ${bad} FAILED` : "update-open-page-prove: ok");
process.exit(bad ? 1 : 0);
