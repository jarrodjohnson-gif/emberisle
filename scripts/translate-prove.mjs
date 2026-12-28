// #3142: a page translator (Chrome, Edge, Safari) swaps each piece of text for its own copy, and React goes on updating the
// original, which is no longer on the page. This imitates one: every text node becomes <font><font>text</font></font>, at once
// and as new text arrives, except under translate="no" or class "notranslate" (the nearest one decides). It is not Google
// Translate or Safari's translator itself.
// 1. Practice at 390x844 (seat strip) and 1280x720 (seat rail): through setup and four turns the points, the hand counts, the
//    cards in hand and the turn line match the game's own state.
// 2. Lobby through server/host.mjs: a new seat's name and Ready show, and the start count follows.
// 3. How to play stays translatable: its text is swapped, "Win at" still follows the host's change, and it closes.
// 4. The invite page may be translated whole: its countdown runs on, its buttons work and Music says what it does.
// No page error anywhere. Run: npm run translate-prove
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";

const PORT = Number(process.env.VITE_PORT) || 8342;
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-translate-"));
process.on("exit", () => rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
});
process.on("exit", () => host.kill());
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const hostPort = await new Promise((resolve, reject) => {
  host.on("exit", (c) => reject(new Error(`host exited: ${c}`)));
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  });
});
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch();
const T0 = Date.now();
const errors = [];
const ok = (what) => console.log(`ok ${what} +${((Date.now() - T0) / 1000).toFixed(1)}s`);

// Runs in the page before any of its scripts.
function translator() {
  const done = new WeakSet();
  const swap = (text) => {
    const at = text.parentElement;
    if (!at || done.has(text) || !text.data.trim() || !document.body?.contains(at) || at.closest("script, style, textarea")) return;
    const said = at.closest('[translate="no"], [translate="yes"], .notranslate');
    if (said && (said.classList.contains("notranslate") || said.getAttribute("translate") === "no")) return;
    const outer = document.createElement("font"), inner = document.createElement("font");
    const copy = document.createTextNode(text.data);
    done.add(copy);
    inner.append(copy);
    outer.append(inner);
    text.replaceWith(outer);
  };
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return swap(node);
    const texts = [], it = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (it.nextNode()) texts.push(it.currentNode);
    texts.forEach(swap);
  };
  new MutationObserver((list) => {
    for (const m of list) m.type === "characterData" ? swap(m.target) : m.addedNodes.forEach(walk);
  }).observe(document, { childList: true, subtree: true, characterData: true });
}

async function open(name, viewport, url) {
  const ctx = await browser.newContext({ viewport, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
  await page.addInitScript(translator);
  await page.addInitScript(() => {
    for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[fn] = function () {};
  });
  await page.goto(url);
  await page.getByTestId("title-card").waitFor();
  // The imitation itself works: text that may be translated is swapped.
  await page.evaluate(() => {
    const p = document.createElement("p");
    p.id = "probe";
    p.translate = true;
    p.textContent = "probe";
    document.body.append(p);
  });
  await page.waitForFunction(() => document.querySelector("#probe > font > font")?.textContent === "probe");
  await page.evaluate(() => document.querySelector("#probe").remove());
  return page;
}

// What the screen says against what the store says, as a list of differences.
const differences = () => {
  const { state: g, localId } = window.__emberisle.getState(), { publicVP, cards } = window.__rules, out = [];
  const text = (el) => {
    if (!el) return null;
    const copy = el.cloneNode(true);
    copy.querySelectorAll(".sr-only").forEach((n) => n.remove());
    return copy.textContent.trim();
  };
  const same = (what, shown, real) => { if (shown !== real) out.push(`${what}: screen "${shown}", game "${real}"`); };
  const rail = !!document.querySelector('[data-testid^="rail-"]');
  for (const p of g.players) {
    const seat = document.querySelector(`[data-testid="${rail ? "rail" : "seat"}-${p.id}"]`);
    const points = text(seat?.querySelector('[data-testid="seat-vp"]'));
    if (rail) {
      same(`${p.name} points`, points?.split("+")[0], `${publicVP(g, p.id)}`);
      same(`${p.name} hand`, text(seat?.querySelector('[data-testid="seat-goods"]')), `${cards(p)} card${cards(p) === 1 ? "" : "s"}`);
    } else same(`${p.name} points`, points, `${publicVP(g, p.id)} ${publicVP(g, p.id) === 1 ? "pt" : "pts"}`);
    if (p.id !== localId) continue;
    for (const [r, n] of Object.entries(p.resources)) {
      const count = document.querySelector(`[data-testid="resource-${r}"] [data-testid="hand-count"]`);
      if (count) same(`own ${r}`, text(count), `${n}`);
    }
  }
  const line = document.querySelector('[data-testid="turn-banner"]');
  const own = { rollOff: "Roll for first place", setupSettle: "Place an outpost", setupRoad: "Place a path", roll: "Roll the dice", main: "Your turn" }[g.phase];
  if (g.phase !== "over" && !line) out.push("no turn line");
  else if (g.current !== localId && g.phase !== "discard") {
    const name = g.players.find((p) => p.id === g.current).name.replace(/ \(bot\)$/, "");
    if (!line.textContent.includes(name)) out.push(`turn line: screen "${line.textContent}", game "${name}"`);
  } else if (g.current === localId && own && !line.textContent.startsWith(own)) out.push(`turn line: screen "${line.textContent}", game "${own}"`);
  return out;
};

async function practice(viewport) {
  const size = `${viewport.width}x${viewport.height}`;
  const page = await open(`practice ${size}`, viewport, `http://127.0.0.1:${PORT}/`);
  await page.evaluate(async () => { window.__rules = await import("/src/lib/game/rules.ts"); });
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state);
  let checked = 0;
  const match = async (when) => {
    // The bots play on while this looks, so it waits for one moment when the whole screen agrees with the game.
    await page.waitForFunction(`(${differences})().length === 0`, null, { polling: 50, timeout: 8000 }).catch(async () => {
      throw new Error(`${size}, ${when}: ${(await page.evaluate(differences)).join("; ")}`);
    });
    checked++;
  };
  let first = null;
  for (let step = 0; step < 200; step++) {
    const now = await page.waitForFunction((first) => {
      const s = window.__emberisle.getState(), g = s.state;
      if (g.phase === "over" || (first !== null && g.turn >= first + 4)) return { end: true, turn: g.turn };
      if (s.offer && s.offer.from !== s.localId && !s.declined.includes(s.localId)) s.answerTrade(false);
      if ((g.discardNeeded?.[s.localId] ?? 0) > 0 || (g.current === s.localId && g.phase !== "discard")) return { phase: g.phase, seq: g.seq, turn: g.turn };
      return null;
    }, first, { polling: 50, timeout: 60000 }).then((h) => h.jsonValue());
    await match(now.end ? "after four turns" : `turn ${now.turn}, ${now.phase}`);
    if (now.end) break;
    if (first === null && now.phase === "roll") first = now.turn;
    await page.evaluate(() => {
      const s = window.__emberisle.getState(), g = s.state, me = s.localId;
      if (g.phase === "rollOff" || g.phase === "roll") s.dispatch({ type: "roll" });
      else if (g.phase === "main") s.dispatch({ type: "endTurn" });
      else if (g.phase === "setupSettle") s.dispatch({ type: "setupSettle", vertexId: s.highlights().vertices[0] });
      else if (g.phase === "setupRoad") s.dispatch({ type: "setupRoad", edgeId: s.highlights().edges[0] });
      else if (g.phase === "discard") {
        let left = g.discardNeeded[me];
        const resources = {};
        for (const [r, n] of Object.entries(g.players.find((p) => p.id === me).resources)) left -= resources[r] = Math.min(left, n);
        s.dispatch({ type: "discard", resources });
      } else if (g.phase === "robber") {
        if (!s.pendingSteal) s.pickHex(s.highlights().hexes[0]);
        const p = window.__emberisle.getState().pendingSteal;
        if (p) s.dispatch({ type: p.kind, hexId: p.hexId, stealFrom: p.targets[0] });
      } else throw new Error(`unexpected phase ${g.phase}`);
    });
    await page.waitForFunction((seq) => window.__emberisle.getState().state.seq > seq, now.seq);
  }
  const g = await page.evaluate(() => { const { state } = window.__emberisle.getState(); return { turn: state.turn, points: state.players.map((p) => window.__rules.publicVP(state, p.id)) }; });
  assert.ok(first !== null && g.turn >= first + 4, `${size}: four turns were played (${first} to ${g.turn})`);
  assert.ok(g.points.every((n) => n >= 2), `${size}: every seat has its setup points (${g.points})`);
  await page.context().close();
  ok(`practice ${size}: points, hands and the turn line match the game at ${checked} stops through setup and four turns (points ${g.points.join(", ")})`);
}

async function lobby() {
  const url = `http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`;
  const size = { width: 390, height: 844 };
  const a = await open("lobby host", size, url);
  await a.getByRole("button", { name: "Host a table" }).click();
  const code = (await a.getByTestId("table-code").textContent()).trim();
  await a.getByTestId("add-bot").first().click();
  const b = await open("lobby guest", size, url);
  await b.locator("summary[aria-label='Your seat']").click();
  await b.getByLabel("Your name").fill("Gus");
  await b.getByLabel("Your name").blur();
  await b.getByPlaceholder(/code/i).fill(code);
  await b.getByRole("button", { name: "Join" }).click();
  await b.getByTestId("table-code").waitFor();
  const row = (page, name, status) => page.waitForFunction(({ name, status }) => [...document.querySelectorAll(".lobby-player")].some((li) =>
    li.querySelector('[data-testid="lobby-name"]').textContent === name && li.querySelector(".lobby-player-status").textContent === status), { name, status }, { timeout: 8000 })
    .catch(async () => { throw new Error(`lobby: no row "${name}, ${status}": ${await page.getByTestId("lobby-players").innerText()}`); });
  for (const page of [a, b]) await row(page, "Gus", "Waiting");
  await b.getByRole("button", { name: "Ready", exact: true }).click();
  for (const page of [a, b]) await row(page, "Gus", "Ready");
  await a.waitForFunction(() => document.querySelector('[data-testid="lobby-status"]').textContent === "2 of 3 ready");
  ok("lobby: a new seat's name and Ready show in both tabs, and the count follows");

  await b.getByRole("button", { name: "How to play" }).click();
  const rules = b.getByRole("region", { name: "Rules and setup" });
  await rules.getByText("Setting up", { exact: true }).waitFor();
  // Every piece of the rules was swapped, in both chunks.
  await b.waitForFunction(() => [...document.querySelectorAll('[aria-label="Rules and setup"] :is(p, h3, figcaption)')].every((el) => el.querySelector("font > font")));
  assert.equal(await rules.locator("p").first().textContent(), "Win at 10 points.");
  await a.getByRole("radio", { name: "7 points" }).click();
  await b.waitForFunction(() => document.querySelector('[aria-label="Rules and setup"] p').textContent === "Win at 7 points.", null, { timeout: 8000 })
    .catch(async () => { throw new Error(`How to play: the host picked 7, the open rules say "${await rules.locator("p").first().textContent()}"`); });
  await b.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await rules.waitFor({ state: "detached" });
  ok("How to play: translated, follows the host's change while open, and closes");
  await a.context().close();
  await b.context().close();
}

async function invite() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (e) => errors.push(`invite: ${e}`));
  // The 3D scene is not what this is about, and the clock below would have it draw a minute of frames. The page has its own way
  // without the library, wherever it is served from.
  await page.route(/^https:|\/vendor\/three-/, (r) => r.abort());
  // 3 PM in New York: four hours to go, whenever this runs.
  await page.clock.install({ time: new Date("2026-12-27T20:00:00Z") });
  await page.addInitScript(translator);
  await page.goto(`http://127.0.0.1:${PORT}/invite.html?code=ABCD`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#ask-title font > font"));
  const count = () => page.locator("#count").textContent();
  await page.clock.runFor(2000);
  const before = await count();
  assert.match(before, /^3h 59m \d\ds$/);
  await page.clock.runFor(61000);
  const after = await count();
  assert.match(after, /^3h 58m \d\ds$/, `invite: the countdown runs on (${before}, then ${after})`);
  await page.locator("#skip").click();
  await page.clock.runFor(3000);
  assert.ok(await page.locator("#p-reveal").evaluate((el) => el.classList.contains("on")), "invite: Skip to map opens the last card");
  assert.equal(await page.locator("#join").getAttribute("href"), "./?code=ABCD&play=1");
  await page.locator("#music").click();
  await page.waitForFunction(() => { const m = document.querySelector("#music"); return m.textContent === `Music: ${m.getAttribute("aria-pressed") === "true" ? "on" : "off"}`; });
  await ctx.close();
  ok(`invite: translated, the countdown runs on (${before}, then ${after}), and Skip to map, Join and Music work`);
}

// Each part runs even if another fails, so one run shows everything that is wrong.
let failed = false;
const part = async (run) => {
  try { await run(); } catch (e) { failed = true; console.log("FAIL", e.message); }
};
await Promise.all([part(() => practice({ width: 390, height: 844 })), part(() => practice({ width: 1280, height: 720 }))]);
await part(lobby);
await part(invite);
if (errors.length) { failed = true; console.log(`FAIL ${errors.length} page errors\n${errors.join("\n")}`); } else ok("no page error");
await browser.close();
await vite.close();
host.kill();
console.log(failed ? "translate-prove FAILED" : "translate-prove ok");
process.exit(failed ? 1 : 0);
