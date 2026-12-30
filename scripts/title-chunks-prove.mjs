// #833: built title controls survive held/failed optional modules. Native host proves fallback Host is private.
// All normal layout, discovery, settings and chunk-retry assertions remain in their existing proofs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { preview } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8491;
const chunks = Object.fromEntries(["OpenTables", "WayfarerOptions"].map(name => {
  const files = readdirSync("dist/assets").filter(p => p.startsWith(name + "-") && p.endsWith(".js"));
  assert.equal(files.length, 1, name + " built chunk");
  return [name, `http://127.0.0.1:${PORT}/assets/${files[0]}`];
}));
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-title-chunks-"));
const profiles = mkdtempSync(path.join(tmpdir(), "emberisle-title-profiles-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url), env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, RESULTS_DIR: `${rooms}/results`, PROFILES_DIR: profiles },
});
const exited = new Promise(resolve => host.once("exit", resolve));
process.on("exit", () => { host.kill(); rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); rmSync(profiles, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
const hostErrors = [];
host.stderr.on("data", d => hostErrors.push(String(d)));
let hostPort;
const started = new Promise((resolve, reject) => {
  host.stdout.on("data", d => { const m = String(d).match(/listening (\d+)/); if (m) { hostPort = Number(m[1]); resolve(); } });
  host.once("error", reject);
  host.once("exit", code => reject(new Error(`host exited ${code}: ${hostErrors.join("")}`)));
});
const startup = setTimeout(() => host.kill(), 15_000);
let vite, browser;
function check(ok, label, data) {
  assert.ok(ok, label + (data === undefined ? "" : " " + JSON.stringify(data)));
  console.log("ok  " + label + (data === undefined ? "" : " " + JSON.stringify(data)));
}
try {
  await started; clearTimeout(startup);
  vite = await preview({ preview: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
  browser = await chromium.launch({
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  async function controlled(name, fail, run) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage(), errors = [];
    const target = chunks[name];
    let release, requested;
    const gate = new Promise(resolve => { release = resolve; });
    const seen = new Promise(resolve => { requested = resolve; });
    // Prevent the separately proven one-time stale reload from swallowing this control's input.
    await page.addInitScript(url => {
      sessionStorage.setItem("emberisle-chunk-reloaded", JSON.stringify([url]));
      // Match the existing discovery proof: CSS/input/network checks need no software GL drawing.
      for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"])
        WebGL2RenderingContext.prototype[fn] = function () {};
    }, target);
    page.on("pageerror", e => { if (!String(e).includes(target)) errors.push(String(e)); });
    page.on("console", m => {
      if (m.type() === "error" && !m.text().includes(target) && m.location().url !== target) errors.push(m.text());
    });
    await page.route(target + "*", async route => {
      requested();
      if (fail) await route.abort();
      else { await gate; await route.continue(); }
    });
    try {
      await page.goto(`http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`, { waitUntil: "domcontentloaded" });
      await page.getByTestId("title-card").waitFor();
      const deadline = setTimeout(() => requested(new Error("optional chunk was not requested")), 8000);
      const observed = await seen; clearTimeout(deadline); if (observed instanceof Error) throw observed;
      if (fail) await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await run(page, release);
      check(errors.length === 0, `${name} ${fail ? "failed" : "held"}: no unrelated browser errors`, errors);
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
      await ctx.close();
    }
  }
  await controlled("OpenTables", false, async (page, release) => {
    check(await page.getByRole("button", { name: "Host a table", exact: true }).isVisible(), "held mode controls retain private Host");
    const input = page.getByRole("textbox", { name: "Join code", exact: true });
    await input.fill("AB"); await input.focus();
    release();
    await page.getByTestId("open-mode-toggle").waitFor();
    check(await input.inputValue() === "AB" && await input.evaluate(el => el === document.activeElement), "mode arrival preserves Join text and focus");
    check(await page.getByTestId("open-mode-toggle").getAttribute("aria-pressed") === "false", "loaded mode remains Private by default");
  });
  await controlled("OpenTables", false, async (page, release) => {
    const hostButton = page.getByRole("button", { name: "Host a table", exact: true });
    const node = await hostButton.elementHandle(); assert.ok(node);
    const box = await hostButton.boundingBox(); assert.ok(box);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    release();
    await page.getByTestId("open-mode-toggle").waitFor();
    check(await node.evaluate(el => el.isConnected), "Host node survives optional mode arrival");
    await page.mouse.up();
    await page.waitForFunction(() => window.__emberisle.getState().screen === "lobby", null, { timeout: 4000 });
    check(true, "module arrival between pointer down/up preserves the first Host tap");
  });
  await controlled("OpenTables", false, async page => {
    await page.getByRole("button", { name: "Play with bots", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().screen === "play");
    check(true, "practice starts while open-table module remains held");
  });
  await controlled("OpenTables", true, async page => {
    await page.getByRole("button", { name: "Host a table", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().screen === "lobby" && window.__emberisle.getState().code);
    const code = await page.evaluate(() => window.__emberisle.getState().code);
    const listed = await page.evaluate(url => new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const deadline = setTimeout(() => { socket.close(); reject(new Error("list reply deadline")); }, 8000);
      socket.onopen = () => socket.send(JSON.stringify({ type: "list" }));
      socket.onerror = e => { clearTimeout(deadline); reject(e); };
      socket.onmessage = e => { const m = JSON.parse(e.data); if (m.type === "openTables") { clearTimeout(deadline); socket.close(); resolve(m.tables.map(t => t.code)); } };
    }), `ws://127.0.0.1:${hostPort}`);
    check(!listed.includes(code), "failed mode controls still host a real private table", { code, listed });
  });
  await controlled("WayfarerOptions", false, async (page, release) => {
    const settings = page.getByTestId("wayfarer-setup");
    check((await settings.locator("summary").textContent()).includes("Game options"), "settings summary stays eager");
    await settings.locator("summary").click();
    check(await settings.getByRole("combobox").count() === 0, "held settings body is isolated from core title controls");
    check(await page.getByRole("button", { name: "Host a table", exact: true }).isVisible(), "held settings retain Host");
    release();
    for (const label of ["Practice", "Online", "Pass and play"]) {
      const select = page.getByRole("combobox", { name: label + " wayfarer" });
      await select.waitFor(); check(await select.inputValue() === "on", label + " keeps its existing default");
    }
    await page.getByRole("combobox", { name: "Online wayfarer" }).selectOption("off");
    check(await page.getByRole("combobox", { name: "Online wayfarer" }).inputValue() === "off" &&
      await page.evaluate(() => window.__emberisle.getState().wayfarerChoices.online === "off"), "loaded settings preserve their existing store action and show the choice");
    check((await page.locator("#wayfarer-help").textContent()) === "Off: the wayfarer never moves or blocks. Sevens still discard, and its fortunes add to the army.", "existing settings help text retained");
    // #3154: the switches sit under words that say what they switch, and those words are the group's name for a screen reader.
    const group = page.getByRole("group", { name: "Wayfarer moves", exact: true });
    const heading = await group.getByText("Wayfarer moves", { exact: true }).boundingBox();
    const first = await group.getByRole("combobox").first().boundingBox();
    check(heading.height >= 12 && heading.width >= 60 && heading.y + heading.height <= first.y + 1, "a visible heading above the first switch names the wayfarer", { heading, first });
    const names = await group.getByRole("combobox").evaluateAll(els => els.map(el => el.getAttribute("aria-label")));
    check(names.length === 3 && names.every(name => name.endsWith(" wayfarer")), "the heading's group holds the three wayfarer switches and no other", names);
  });
  await controlled("WayfarerOptions", true, async page => {
    await page.getByRole("button", { name: "Host a table", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle.getState().screen === "lobby");
    check(true, "failed optional settings do not block hosting");
  });
  check(hostErrors.length === 0, "no host errors", hostErrors);
  console.log("title-chunks-prove: all passed");
} finally {
  clearTimeout(startup);
  await browser?.close();
  await vite?.close();
  host.kill();
  await exited;
}
