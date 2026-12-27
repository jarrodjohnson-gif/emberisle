// #2200: the "Fog of war" choice in Game options, through the real title and lobby, against a real host.
// At 320x568, 390x844, 844x390 and 1280x720: the select reads Off by default with its plain sentence and is a 44 px control on
// screen. Picking On changes the sentence and the held choice. A table hosted with On tells a guest that sent the fog cap
// "fog: on" in its welcome, and the host's lobby caption reads "Wayfarer on · Fog on". Leaving for the title puts the choice
// back to Off. A table hosted with Off has the plain caption, and its guest's welcome has no fog field.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import WebSocket from "../server/node_modules/ws/wrapper.mjs";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-fog-options-ui-"));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sockets = [], errors = [];
let host, hostPort, vite, browser, port = Number(process.env.VITE_PORT) || 0;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

async function client(hello) {
  hello = { caps: ["expanded", "counter", "fog"], ...hello };
  const ws = new WebSocket(`ws://127.0.0.1:${hostPort}`), messages = [];
  sockets.push(ws);
  let state;
  ws.on("message", (d) => { const m = JSON.parse(String(d)); messages.push(m); if (m.type === "state") state = m; });
  await new Promise((r) => ws.on("open", r));
  ws.send(JSON.stringify({ type: "hello", ...hello }));
  const next = async (type, test = () => true) => {
    for (let i = 0; i < 500; i++) { const m = messages.find((m) => m.type === type && test(m)); if (m) return structuredClone(m); await wait(10); }
    throw Error(`timeout ${type}: ${JSON.stringify(messages.slice(-3))}`);
  };
  const welcome = await next("welcome");
  return { ws, next, welcome, send: (m) => ws.send(JSON.stringify({ ...state?.actionStamp, cid: crypto.randomUUID(), ...m })) };
}
const url = () => `http://127.0.0.1:${port}/?host=${encodeURIComponent(`ws://127.0.0.1:${hostPort}`)}`;
const caption = async (page) => (await page.getByTestId("lobby-caption").textContent()).replaceAll("\u00a0", " ");
const OFF = "Full island for every seat.", ON = "Land unveils for all where anyone builds. Hidden tiles never leave the host.";

try {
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
  mkdirSync("test-results", { recursive: true });

  const choice = (page) => page.evaluate(() => window.__emberisle.getState().fogChoice);
  const hostTable = async (page) => {
    await page.getByRole("button", { name: "Host a table", exact: true }).click();
    await page.getByTestId("lobby-card").waitFor();
    await page.waitForFunction(() => window.__emberisle.getState().code.length === 4);
    return page.evaluate(() => window.__emberisle.getState().code);
  };
  // #2869: with Game options open, the first four dropdowns sit at least 8 px apart and each stays a 44 px control.
  const spaced = async (page, tag) => {
    const rows = [];
    for (const name of ["Seats", "Practice wayfarer", "Online wayfarer", "Pass and play wayfarer"]) rows.push(await page.getByLabel(name, { exact: true }).boundingBox());
    const gaps = rows.slice(1).map((r, i) => r.y - (rows[i].y + rows[i].height));
    assert.ok(rows.every((r) => r.height >= 44) && gaps.every((g) => g >= 8), `${tag}: 8 px between 44 px dropdowns: ${JSON.stringify(gaps)}`);
  };
  // 956x440 is measured on the title only: two more hosted tables would pass the host's limit of 8 new tables.
  const wide = await browser.newPage({ viewport: { width: 956, height: 440 }, hasTouch: true, reducedMotion: "reduce" });
  wide.on("pageerror", (e) => errors.push(`956x440: ${e.message}`));
  await wide.goto(url());
  await wide.locator('[data-testid="wayfarer-setup"] > summary').click();
  await spaced(wide, "956x440");
  await wide.close();
  const views = [[320, 568], [390, 844], [844, 390], [1280, 720]];
  for (const [width, height] of views) {
    const tag = `${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 900, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
    await page.goto(url());
    await page.getByRole("button", { name: "Host a table", exact: true }).waitFor();
    await page.locator('[data-testid="wayfarer-setup"] > summary').click();
    const select = page.getByLabel("Online fog of war", { exact: true });
    const help = () => page.locator("#fog-help").innerText();
    await select.scrollIntoViewIfNeeded();
    await spaced(page, tag);
    assert.equal(await select.inputValue(), "off", `${tag}: Off is the default`);
    assert.deepEqual(await select.locator("option").allTextContents(), ["Off", "On"], `${tag}: two choices`);
    assert.equal(await help(), OFF, `${tag}: the Off sentence`);
    const box = await select.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, `${tag}: a 44 px control on screen: ${JSON.stringify(box)}`);
    await select.selectOption("on");
    assert.equal(await help(), ON, `${tag}: the On sentence`);
    assert.equal(await choice(page), "on", `${tag}: the pick is held`);
    await page.screenshot({ path: `test-results/fog-options-title-${tag}.png` });

    const code = await hostTable(page);
    await page.waitForFunction(() => document.querySelector('[data-testid="lobby-caption"]')?.textContent?.includes("Fog"));
    const guest = await client({ code, name: "Tide" });
    assert.equal(guest.welcome.fog, "on", `${tag}: a guest's welcome says fog on`);
    assert.equal(await caption(page), "Wayfarer on · Fog on", `${tag}: the host's caption`);
    guest.ws.terminate();

    await page.evaluate(() => window.__emberisle.getState().goTitle());
    await page.getByRole("button", { name: "Host a table", exact: true }).waitFor();
    assert.equal(await choice(page), "off", `${tag}: the title resets the choice`);
    if (!(await select.isVisible())) await page.locator('[data-testid="wayfarer-setup"] > summary').click();
    assert.equal(await select.inputValue(), "off", `${tag}: Game options shows Off again`);
    assert.equal(await help(), OFF, `${tag}: the Off sentence is back`);

    const plainCode = await hostTable(page);
    await page.waitForFunction(() => document.querySelector('[data-testid="lobby-caption"]')?.textContent?.includes("Wayfarer"));
    const plain = await client({ code: plainCode, name: "Pine" });
    assert.ok(!("fog" in plain.welcome), `${tag}: an Off table's welcome has no fog field`);
    assert.equal(await caption(page), "Wayfarer on", `${tag}: the Off caption`);
    plain.ws.terminate();
    await context.close();
    console.log(`${tag}: Off by default, On held and heard by a guest ("Wayfarer on · Fog on"), reset on leaving, Off table plain; select ${Math.round(box.width)}x${Math.round(box.height)} px`);
  }
  assert.deepEqual(errors, []);
  console.log("fog-options-prove: all passed; pictures in test-results/fog-options-*.png");
} finally {
  for (const ws of sockets) ws.terminate();
  await browser?.close();
  await vite?.close();
  host?.kill("SIGKILL");
}
