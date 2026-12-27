// #1262: the Play games shelf and Sandwich Stacker, in a real tab through the Vite dev server.
// Checks the two lobby tabs, the shelf, the open game fully above the footer at 390x844 and 1280x720,
// 44 px targets, 8 px gaps, text contrast, Start closing the game, and Ready leaving it open.
// Ruffle is a script tag, never a static import. Pictures: docs/proofs/1262/.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";

const out = process.env.LOBBY_PROOF_OUT || "docs/proofs/1262";
mkdirSync(out, { recursive: true });

function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) walk(file, acc);
    else if (/\.(tsx?|jsx?|mjs)$/.test(name)) acc.push(file);
  }
  return acc;
}
const importRuffle = /(?:import\s*\(|from\s+|require\s*\()\s*["'][^"']*ruffle[^"']*["']/;
for (const file of walk("src")) {
  assert.doesNotMatch(readFileSync(file, "utf8"), importRuffle, `${file} imports Ruffle`);
}
const waitSrc = readFileSync("src/components/game/LobbyWaitBox.tsx", "utf8");
assert.match(waitSrc, /script\.src\s*=\s*`\$\{base\}minigames\/ruffle\/ruffle\.js`/);
assert.match(waitSrc, /allowScriptAccess:\s*false/);
assert.match(waitSrc, /allowNetworking:\s*"none"/);
assert.match(waitSrc, /volume:\s*0/);
assert.doesNotMatch(readFileSync("src/components/game/chunks.ts", "utf8"), /LobbyWaitBox/);
assert.doesNotMatch(readFileSync("vite.config.ts", "utf8"), importRuffle);
if (existsSync("dist/assets")) {
  for (const file of readdirSync("dist/assets").filter((name) => name.endsWith(".js"))) {
    const text = readFileSync(`dist/assets/${file}`, "utf8");
    assert.doesNotMatch(text, /@ruffle-rs\/ruffle/, `${file} names the Ruffle package`);
    if (!file.startsWith("LobbyWaitBox-")) assert.doesNotMatch(text, /minigames\/ruffle\/ruffle\.js/, `${file} points at Ruffle`);
  }
}
console.log("ok  source graph: Ruffle is not imported");

let rooms;
let host;
let vite;
let url;
let browser;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const problems = [];
const requests = [];

function assertNoRuffleModule() {
  for (const id of vite.moduleGraph.idToModuleMap.keys()) {
    assert.ok(!id.includes("@ruffle-rs/ruffle") && !id.includes("ruffle.js"), `Ruffle entered the Vite module graph: ${id}`);
  }
}

async function client(viewport, touch, insets) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", { features: [{ name: "pointer", value: touch ? "coarse" : "fine" }] });
  if (insets) await session.send("Emulation.setSafeAreaInsetsOverride", { insets });
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") problems.push(m.text()); });
  page.on("requestfailed", (r) => problems.push(`failed ${r.url()}`));
  page.on("response", (r) => { if (r.status() >= 400) problems.push(`${r.status()} ${r.url()}`); });
  page.on("request", (r) => requests.push(r.url()));
  await page.addInitScript((name) => localStorage.setItem("emberisle-name", name), "Jarrod");
  await page.goto(url);
  await page.waitForFunction(() => !!window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().hostTable());
  await page.getByTestId("lobby-card").waitFor();
  return page;
}

async function until(fn, what, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out: ${typeof what === "function" ? await what() : what}`);
}

const minigames = () => requests.filter((item) => item.includes("/minigames/"));
// Ruffle names the first player ruffle-player and the next ruffle-player-1, after the first was removed.
const ruffleCount = (page) => page.evaluate(() => [...document.querySelectorAll("*")].filter((el) => /^RUFFLE-PLAYER/.test(el.tagName)).length);

async function openShelf(page) {
  await page.getByRole("tab", { name: "Play games" }).click();
  await page.locator(".ls").waitFor();
  await logo(page, ".lt", "shelf");
}

async function openStacker(page) {
  await page.locator(".lt button").click();
  await page.getByTestId("lobby-wait").waitFor();
  await until(async () => (await page.getByTestId("lobby-wait-status").textContent()) !== "Loading…", "Sandwich Stacker left Loading");
  const status = await page.getByTestId("lobby-wait-status").textContent();
  assert.ok(!status.includes("Couldn't"), `Sandwich Stacker failed to load (${status})`);
  await until(async () => (await ruffleCount(page)) === 1, "one ruffle player");
  await logo(page, ".lobby-wait-head", "header");
}

// #1280: the original captured art loads only with the shelf and is never stretched.
async function logo(page, selector, label) {
  const image = page.locator(selector).getByRole("img", { name: "Sandwich Stacker", exact: true });
  await image.waitFor();
  await image.evaluate((el) => el.decode());
  const m = await image.evaluate((el) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return { natural: [el.naturalWidth, el.naturalHeight], complete: el.complete,
      fit: s.objectFit, x: r.x, y: r.y, right: r.right, bottom: r.bottom,
      width: r.width, height: r.height, viewport: [innerWidth, innerHeight] };
  });
  assert.equal(m.complete, true, `${label}: logo loaded`);
  assert.deepEqual(m.natural, [240, 210], `${label}: original captured art dimensions`);
  assert.equal(m.fit, "contain", `${label}: logo preserves its natural aspect ratio`);
  assert.ok(m.width > 0 && m.height > 0 && m.x >= 0 && m.y >= 0 && m.right <= m.viewport[0] && m.bottom <= m.viewport[1], `${label}: logo visible inside viewport ${JSON.stringify(m)}`);
  const box = page.locator(selector);
  if (label === "shelf") {
    assert.equal(await box.getAttribute("aria-label"), "Sandwich Stacker", "shelf tile accessible name");
    const target = await box.locator("button").boundingBox();
    assert.ok(target.width >= 44 && target.height >= 44, "shelf Play target at least 44px");
  }
  console.log(`ok  ${m.viewport.join("x")} ${label}: captured logo loaded, contained and named ${JSON.stringify(m)}`);
  await page.screenshot({ path: `${out}/logo-${label}-${m.viewport.join("x")}.png` });
}

function lum(rgb) {
  const [r, g, b] = rgb.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

async function contrast(page, label) {
  const rows = await page.evaluate(() => {
    const px = (css) => {
      const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      c.fillStyle = "#000";
      c.fillStyle = css;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data];
    };
    const bgOf = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const got = px(getComputedStyle(n).backgroundColor);
        if (got[3] > 200) return got.slice(0, 3);
      }
      return [243, 246, 245];
    };
    const seen = [];
    for (const el of document.querySelectorAll(".ly *, .lm button, .lm button span")) {
      let host = false;
      for (let n = el; n; n = n.parentElement) if (/^RUFFLE-PLAYER/.test(n.tagName)) host = true;
      if (host || el.children.length) continue;
      const text = el.textContent.trim();
      if (!text) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) continue;
      const s = getComputedStyle(el);
      seen.push({ text, fg: px(s.color).slice(0, 3), bg: bgOf(el) });
    }
    return seen;
  });
  assert.ok(rows.length > 0, `${label}: contrast found text`);
  for (const row of rows) assert.ok(ratio(row.fg, row.bg) >= 4.5, `${label}: "${row.text}" contrast ${ratio(row.fg, row.bg).toFixed(2)}`);
}

// #1917: the 38fr column and the one-line Play games tab come from a style container query, a frame
// after the first layout. A gap read in that frame can see Numbers wrapped over Play games.
async function layoutSettled(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const queryApplied = () => {
      const root = document.querySelector(".lobby-layout");
      const play = document.querySelector(".lm button:last-child");
      const rules = document.querySelector(".lobby-rules");
      if (!root || !play || !rules) return false;
      const shortWide = innerWidth >= 701 && innerHeight <= 600 && innerWidth > innerHeight;
      const big = getComputedStyle(root).getPropertyValue("--lobby-big").trim() === "1";
      if (!shortWide || big) return true;
      return getComputedStyle(play).whiteSpace === "nowrap" && getComputedStyle(rules).flexWrap === "wrap";
    };
    const codeFitted = () => {
      const code = document.querySelector('[data-testid="table-code"]');
      return !code || code.scrollWidth <= code.clientWidth + 1;
    };
    const stamp = () => {
      const el = document.querySelector('[data-testid="lobby-numbers"]') || document.querySelector(".lm");
      const r = el.getBoundingClientRect();
      return `${r.x.toFixed(2)} ${r.y.toFixed(2)} ${r.width.toFixed(2)} ${r.height.toFixed(2)}`;
    };
    const deadline = performance.now() + 5000;
    let prev = "";
    for (;;) {
      if (performance.now() > deadline) throw new Error("lobby layout did not settle");
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const next = stamp();
      if (queryApplied() && codeFitted() && next === prev) return;
      prev = next;
    }
  });
}
async function geometry(page, label) {
  await layoutSettled(page);
  const data = await page.evaluate(() => {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const card = document.querySelector('[data-testid="lobby-card"]');
    const foot = document.querySelector('[data-testid="lobby-actions"]');
    const wait = document.querySelector('[data-testid="lobby-wait"]');
    const stage = document.querySelector('[data-testid="lobby-wait-stage"]');
    const controls = [...card.querySelectorAll("button, input, [role=tab]")].filter((el) => el.getBoundingClientRect().width > 0);
    return {
      wait: rect(wait), foot: rect(foot), stage: rect(stage),
      viewH: innerHeight, viewW: innerWidth,
      controls: controls.map((el) => ({ label: el.getAttribute("aria-label") || el.textContent.trim(), ...rect(el) })),
    };
  });
  assert.ok(data.wait.bottom <= data.foot.y + 0.5, `${label}: game bottom ${data.wait.bottom} above footer ${data.foot.y}`);
  assert.ok(data.stage.bottom <= data.foot.y + 0.5, `${label}: stage above the footer`);
  assert.ok(data.wait.y >= 0 && data.wait.x >= 0 && data.wait.bottom <= data.viewH + 0.5 && data.wait.right <= data.viewW + 0.5, `${label}: game inside the viewport ${JSON.stringify(data.wait)} view ${data.viewW}x${data.viewH}`);
  assert.ok(Math.abs(data.stage.width / data.stage.height - 580 / 320) < 0.02, `${label}: stage 580:320 (${data.stage.width}x${data.stage.height})`);
  for (const c of data.controls) assert.ok(c.width >= 44 && c.height >= 44, `${label}: ${c.label} target ${c.width}x${c.height}`);
  for (let i = 0; i < data.controls.length; i++) for (const b of data.controls.slice(i + 1)) {
    const a = data.controls[i];
    const gap = Math.max(b.x - a.right, a.x - b.right, b.y - a.bottom, a.y - b.bottom);
    assert.ok(gap >= 7.99, `${label}: ${a.label} / ${b.label} gap ${gap}`);
  }
}

// #1639: a phone on its side. The stage may shrink to fit (Ruffle letterboxes it), but header, stage, Left/Right,
// the status line and the footer stack without overlap, nothing is clipped, and every control is 44 px inside the view.
async function landscape(page, label) {
  await layoutSettled(page);
  const data = await page.evaluate(() => {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    const card = document.querySelector('[data-testid="lobby-card"]');
    const status = document.querySelector('[data-testid="lobby-wait-status"]');
    const parts = [".lobby-wait-head", '[data-testid="lobby-wait-stage"]', ".lobby-wait-holds", '[data-testid="lobby-wait-status"]', '[data-testid="lobby-actions"]']
      .map((sel) => ({ label: sel, ...rect(document.querySelector(sel)) }));
    const controls = [...card.querySelectorAll("button, input, [role=tab]")].filter((el) => el.getBoundingClientRect().width > 0);
    const texts = [...card.querySelectorAll("*")].filter((el) => {
      if (el.closest("ruffle-player, [data-testid=lobby-wait-stage]")) return false;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      return own && el.getBoundingClientRect().width > 0;
    });
    const small = texts.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => `${el.textContent.trim()} ${getComputedStyle(el).fontSize}`);
    return {
      parts, small, texts: texts.length, viewW: innerWidth, viewH: innerHeight,
      status: { height: status.clientHeight, scroll: status.scrollHeight, line: parseFloat(getComputedStyle(status).lineHeight) },
      controls: controls.map((el) => ({ label: el.getAttribute("aria-label") || el.textContent.trim(), ...rect(el) })),
    };
  });
  // #2663: on a 320 px tall phone Left and Right share one row with the status line between them (their row is
  // `display: contents`), so they leave the stack and must sit below the stage, either side of the status line.
  if (data.parts[2].width === 0) {
    const [left, right] = ["Left", "Right"].map((name) => data.controls.find((c) => c.label === name));
    const [st, status] = [data.parts[1], data.parts[3]];
    assert.ok(left && right && left.y >= st.bottom - 0.5 && right.y >= st.bottom - 0.5, `${label}: Left and Right below the stage`);
    assert.ok(left.right <= status.x + 0.5 && right.x >= status.right - 0.5, `${label}: the status line sits between Left and Right`);
    assert.ok(status.y >= left.y - 0.5 && status.bottom <= left.bottom + 0.5, `${label}: the status line level with Left and Right`);
    data.parts.splice(2, 1);
  }
  for (let i = 1; i < data.parts.length; i++) {
    const [a, b] = [data.parts[i - 1], data.parts[i]];
    assert.ok(a.height > 0 && a.bottom <= b.y + 0.5, `${label}: ${a.label} bottom ${a.bottom} above ${b.label} top ${b.y}`);
  }
  for (const p of data.parts) assert.ok(p.x >= 0 && p.y >= 0 && p.right <= data.viewW + 0.5 && p.bottom <= data.viewH + 0.5, `${label}: ${p.label} inside the viewport ${JSON.stringify(p)}`);
  assert.ok(data.status.height >= data.status.line && data.status.scroll <= data.status.height, `${label}: status line not clipped ${JSON.stringify(data.status)}`);
  assert.ok(data.texts >= 8, `${label}: the text-size check saw the card's texts (${data.texts})`);
  assert.deepEqual(data.small, [], `${label}: text under 12 px`);
  // The stage is the part that gives way here, so it has a floor: the game stays at least 120 px tall.
  assert.ok(data.parts[1].height >= 120, `${label}: stage at least 120 px tall (${data.parts[1].height})`);
  const want = ["Sound off", "Close", "Left", "Right", "Ready", "Leave table"];
  for (const name of want) assert.ok(data.controls.some((c) => c.label === name), `${label}: ${name} shown`);
  for (const c of data.controls) {
    assert.ok(c.width >= 44 && c.height >= 44, `${label}: ${c.label} target ${c.width}x${c.height}`);
    assert.ok(c.x >= 0 && c.y >= 0 && c.right <= data.viewW + 0.5 && c.bottom <= data.viewH + 0.5, `${label}: ${c.label} inside the viewport ${JSON.stringify(c)}`);
  }
  for (let i = 0; i < data.controls.length; i++) for (const b of data.controls.slice(i + 1)) {
    const a = data.controls[i];
    const gap = Math.max(b.x - a.right, a.x - b.right, b.y - a.bottom, a.y - b.bottom);
    assert.ok(gap >= 7.99, `${label}: ${a.label} / ${b.label} gap ${gap}`);
  }
  const stage = data.parts[1];
  console.log(`ok  ${label}: stack ${data.parts.map((p) => `${p.label} ${p.y}-${p.bottom}`).join(", ")}; stage ${stage.width}x${stage.height}; status ${JSON.stringify(data.status)}; ${data.texts} texts checked`);
  console.log(`ok  ${label}: targets ${data.controls.map((c) => `${c.label} ${c.width}x${c.height}`).join(", ")}`);
}

try {
  rooms = mkdtempSync(path.join(tmpdir(), "emberisle-1262-rooms-"));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: `${rooms}/results`, OPEN_CAP: "100" },
  });
  const hostPort = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${hostPort}`;
  browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"],
  });
  const desk = await client({ width: 1280, height: 720 }, false);
  assert.equal(await desk.locator(".lm button").count(), 2, "two lobby controls");
  assert.equal(await desk.getByTestId("lobby-chat").getByRole("tab").count(), 2, "chat still has two tabs");
  assert.equal(await desk.getByRole("tab").count(), 4, "the page has the two chat tabs and the two lobby tabs");
  assert.equal(await desk.locator(".ls").count(), 0);
  assert.equal(await desk.getByTestId("lobby-players").count(), 1);
  await desk.evaluate(() => document.fonts.ready);
  assert.equal(minigames().length, 0, "nothing under /minigames/ before a game opens");
  assert.ok(!requests.some((r) => r.includes("sandwich-stacker-logo.png")), "logo is not fetched on the Table tab");
  assert.equal(await desk.locator("ruffle-player, script[src*='ruffle']").count(), 0);
  assert.equal(await desk.getByRole("tab", { name: "Table", exact: true }).getAttribute("aria-selected"), "true");
  await desk.getByTestId("add-bot").first().click();
  await desk.getByTestId("add-bot").first().click();
  await desk.waitForFunction(() => window.__emberisle.getState().seats.length === 3);

  await openShelf(desk);
  assert.equal(await desk.getByRole("heading", { name: "While you wait" }).count(), 1);
  assert.equal(await desk.locator(".lt").getByText("Sandwich Stacker", { exact: true }).count(), 1);
  assert.equal(await desk.locator(".lt").getByText("Solo", { exact: true }).count(), 1);
  assert.equal(await desk.locator(".lt button").count(), 1);
  assert.equal(await desk.getByText("Trivia").count(), 0);
  assert.equal(await desk.getByTestId("ttt-tile").getByText("Tic-tac-toe", { exact: true }).count(), 1);
  assert.equal(await desk.getByTestId("lobby-players").count(), 0);
  assert.equal(await desk.getByTestId("lobby-chat").count(), 0);
  assert.equal(await desk.locator(".lr").count(), 1);
  await desk.getByRole("button", { name: "Ready", exact: true }).waitFor();
  const rosterLines = await desk.locator(".lr").evaluate((el) => el.getClientRects().length);
  assert.equal(rosterLines, 1, "roster is one line");
  assert.equal(minigames().length, 0, "the shelf does not load Ruffle");
  await contrast(desk, "shelf 1280");

  await openStacker(desk);
  assertNoRuffleModule();
  const paths = minigames().map((item) => new URL(item).pathname);
  assert.ok(paths.includes("/minigames/ruffle/ruffle.js") && paths.some((item) => item.endsWith(".wasm")) && paths.includes("/minigames/sandwichStacker.swf"), `fetched Ruffle from /minigames (${paths.join(", ")})`);
  assert.equal(await desk.getByTestId("lobby-wait-sound").getAttribute("aria-pressed"), "false");
  assert.equal(await desk.evaluate(() => [...document.querySelectorAll("*")].find((el) => /^RUFFLE-PLAYER/.test(el.tagName)).ruffle().volume), 0);
  assert.equal(await desk.getByTestId("lobby-wait-left").isVisible(), false, "desktop has no Left button");
  assert.equal(await desk.getByTestId("lobby-wait-right").isVisible(), false, "desktop has no Right button");
  assert.match(await desk.getByTestId("lobby-wait-status").textContent(), /Arrow keys/);
  await geometry(desk, "1280x720");
  await contrast(desk, "game 1280");
  const scriptType = await desk.evaluate(() => [...document.scripts].find((s) => s.src.includes("ruffle.js"))?.type ?? "");
  assert.ok(scriptType === "" || scriptType === "text/javascript", `Ruffle script type ${scriptType}`);
  await desk.screenshot({ path: `${out}/1280x720.png` });

  await desk.evaluate(() => {
    window.__seen = [];
    window.addEventListener("keydown", (e) => window.__seen.push({ key: e.key, prevented: e.defaultPrevented }));
  });
  await desk.evaluate(() => [...document.querySelectorAll("*")].find((el) => /^RUFFLE-PLAYER/.test(el.tagName)).focus());
  await desk.keyboard.press("ArrowLeft");
  const inside = await desk.evaluate(() => window.__seen.splice(0));
  assert.ok(inside.length === 1 && inside[0].prevented, "arrow on the player is default-prevented");

  await desk.getByRole("button", { name: "Ready", exact: true }).click();
  assert.equal(await ruffleCount(desk), 1, "Ready does not close the game");
  await desk.getByTestId("lobby-wait").waitFor();
  await desk.getByRole("button", { name: "Start", exact: true }).click();
  await desk.waitForFunction(() => window.__emberisle.getState().screen === "play");
  assert.equal(await ruffleCount(desk), 0, "Start closes the game");
  await desk.context().close();
  console.log("ok  1280x720: shelf, stacker above the footer, Ready stays, Start closes");

  const phone = await client({ width: 390, height: 844 }, true);
  assert.equal(await phone.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "phone pointer is coarse");
  await openShelf(phone);
  await openStacker(phone);
  assert.equal(await phone.getByTestId("lobby-wait-left").isVisible(), true);
  assert.equal(await phone.getByTestId("lobby-wait-right").isVisible(), true);
  assert.match(await phone.getByTestId("lobby-wait-status").textContent(), /Hold to move/);
  await geometry(phone, "390x844");
  await contrast(phone, "game 390");
  const grown = await phone.evaluate(() => {
    const card = document.querySelector('[data-testid="lobby-card"]').getBoundingClientRect();
    return card.top < 16;
  });
  assert.ok(grown, "phone card grows upward while the game is open");
  await phone.evaluate(() => {
    window.__keys = [];
    const player = [...document.querySelectorAll("*")].find((el) => /^RUFFLE-PLAYER/.test(el.tagName));
    player.addEventListener("keyup", (e) => window.__keys.push(`keyup:${e.code}`));
    player.addEventListener("keydown", (e) => window.__keys.push(`keydown:${e.code}`));
    document.querySelector('[data-testid="lobby-wait-left"]').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1 }));
  });
  await until(async () => ((await phone.evaluate(() => window.__keys)) ?? []).includes("keydown:ArrowLeft"), "Left holds ArrowLeft");
  await phone.getByRole("button", { name: "Close", exact: true }).click();
  await until(async () => (await ruffleCount(phone)) === 0, "Close removes the player");
  const keys = await phone.evaluate(() => window.__keys);
  assert.ok(keys.includes("keyup:ArrowLeft"), `Close releases the held key (${keys.join(", ")})`);
  await phone.locator(".ls").waitFor();
  await openStacker(phone);
  await phone.getByRole("button", { name: "Ready", exact: true }).click();
  assert.equal(await ruffleCount(phone), 1, "Ready does not close the phone game");
  await phone.screenshot({ path: `${out}/390x844.png` });
  await phone.getByRole("button", { name: "Leave table" }).click();
  await phone.getByTestId("title-card").waitFor();
  assert.equal(await ruffleCount(phone), 0, "leaving removes the player");
  await phone.context().close();
  console.log("ok  390x844: touch buttons, above the footer, Close and Leave remove the player");

  const small = await client({ width: 320, height: 568 }, true);
  await openShelf(small);
  await openStacker(small);
  // #2683: the smallest portrait phone (the 4-inch SE, no notch, insets 0) gets the same layout checks as 390x844,
  // not only a picture: game and stage inside the screen and above the Ready row, 580:320 stage, 44 px targets 8 px apart, contrast.
  await geometry(small, "320x568");
  await contrast(small, "game 320");
  console.log("ok  320x568: game and stage above the footer, inside the view, targets and contrast");
  await small.screenshot({ path: `${out}/320x568.png` });
  await small.context().close();
  console.log("ok  320x568: picture saved");

  const sideways = await client({ width: 844, height: 390 }, true);
  await openShelf(sideways);
  const play = await sideways.locator(".lt button").boundingBox();
  assert.ok(play.width >= 44 && play.height >= 44 && play.x >= 0 && play.y >= 0 && play.x + play.width <= 844 && play.y + play.height <= 390, `844x390: shelf Play ${JSON.stringify(play)}`);
  await openStacker(sideways);
  await landscape(sideways, "844x390");
  await contrast(sideways, "game 844");
  mkdirSync("docs/proofs/1639", { recursive: true });
  await sideways.screenshot({ path: "docs/proofs/1639/844x390.png" });
  await sideways.context().close();
  console.log("ok  844x390: shelf, header logo, stack without overlap, 44 px targets inside the view");

  // #2649: the Duo, both ways round and its outer screen, with the safe areas each one has.
  // 320x568 is run above and needs no second pass. 568x320 (the SE on its side, no notch, no insets) follows below (#2663).
  const EXTRA = [
    { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
    { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
    { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  ];
  for (const { width, height, insets } of EXTRA) {
    const size = `${width}x${height}`;
    const page = await client({ width, height }, true, insets);
    await openShelf(page);
    await openStacker(page);
    if (width > height) await landscape(page, size);
    else await geometry(page, size);
    await contrast(page, `game ${width}`);
    await page.context().close();
    console.log(`ok  ${size}: shelf, header logo, game above the footer, targets and contrast with insets ${JSON.stringify(insets)}`);
  }

  // #2663: the 4-inch SE on its side has no notch, so its safe-area insets are 0. The stage was 78 px tall here.
  const se = await client({ width: 568, height: 320 }, true, { top: 0, right: 0, bottom: 0, left: 0 });
  await openShelf(se);
  await openStacker(se);
  await landscape(se, "568x320");
  await contrast(se, "game 568");
  await se.screenshot({ path: `${out}/568x320.png` });
  await se.context().close();
  console.log("ok  568x320: Left/Right either side of the hint, a 120 px+ stage, stack without overlap, 44 px targets inside the view");

  assert.deepEqual(problems, [], `browser errors:\n${problems.join("\n")}`);
  console.log("lobby-wait-box-prove: ok");
} catch (error) {
  if (problems.length) console.error(problems.join("\n"));
  throw error;
} finally {
  if (browser) await browser.close().catch(() => {});
  if (vite) await vite.close().catch(() => {});
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  }
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
