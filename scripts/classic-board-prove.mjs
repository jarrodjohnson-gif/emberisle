// #760: the local board-look preference and the final Classic acceptance, on the real renderer, store and Table menu.
// Run one browser proof at a time: npm run classic-board-prove (about ten minutes on a software GPU).
// - Build graph: gzip by chunk, and Classic outside the entry, IslandCanvas and Jelly static dependency paths.
// - Storage: missing, invalid, valid, blocked-read and blocked-write; the choice reaches the renderer, survives a reload, a new
//   game and a renderer remount, and a blocked write still holds for the page.
// - Menu at 320x568, 440x956, 956x440 and 1280x720: the Board row under Water and View, showing the choice in use, 44 px
//   targets, focus, reachability inside the panel, and the camera unchanged by a switch.
// - Quality: forced full and lite, crystal and simple water, both cameras and reduced motion, each with an explicit Classic
//   request that must be displayed, ready and error-free (a failed chunk fails the proof, never skips it).
// - Failure: an injected import failure shows "Classic could not load" with Retry; Jelly stays; Retry recovers.
//   Unmount during that failed load, remount, and the new failure still shows (#1949).
//   Retry then, with the chunk unblocked: Classic loads on the live renderer.
//   CLASSIC_BOARD_CASE=1949 runs just that case.
//   CLASSIC_BOARD_CASE=cost runs just the cost gate; CLASSIC_SLOW_PCT=20 slows Classic lite by 20% as a control that must fail.
// - Two clients in one room: different looks, equal canonical state, no message sent or received because of a look.
// - Cost: five interleaved Classic-lite/Jelly-lite runs, median of the per-run mean frame interval (the 6 s window over frames drawn) within ten percent.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { chromium } from "./proof-browser.mjs";
import { build, createServer } from "vite";

const check = (ok, label, detail) => {
  if (!ok) assert.fail(detail === undefined ? label : `${label}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  console.log(`ok  ${label}`);
};

// ---- Build graph -------------------------------------------------------------------------------------------------------------
let outDir;
let rooms;
const removeTemps = () => {
  if (outDir) rmSync(outDir, { recursive: true, force: true });
  if (rooms) {
    rmSync(rooms, { recursive: true, force: true });
    rmSync(`${rooms}.bak`, { recursive: true, force: true });
  }
};
process.on("exit", removeTemps);
if (!["1949", "cost"].includes(process.env.CLASSIC_BOARD_CASE ?? "")) {
outDir = mkdtempSync(path.join(tmpdir(), "emberisle-760-dist-"));
await build({ logLevel: "silent", build: { outDir, emptyOutDir: true } });
{
  const assets = path.join(outDir, "assets");
  const files = readdirSync(assets).filter((f) => f.endsWith(".js"));
  const text = new Map(files.map((f) => [f, readFileSync(path.join(assets, f), "utf8")]));
  const statics = (f) => [...text.get(f).matchAll(/(?:^|[;}])\s*(?:import|export)[^"';]*?from\s*"\.\/([^"]+\.js)"|(?:^|[;}])import\s*"\.\/([^"]+\.js)"/g)].map((m) => m[1] ?? m[2]).filter((n) => text.has(n));
  const closure = (roots) => {
    const seen = new Set(roots);
    for (const f of seen) for (const n of statics(f)) seen.add(n);
    return seen;
  };
  const html = readFileSync(path.join(outDir, "index.html"), "utf8");
  const entry = path.basename(html.match(/<script type="module"[^>]* src="([^"]+)"/)[1]);
  const find = (re) => files.filter((f) => re.test(f));
  const classic = find(/^(classic-board|terrain-classic)-/);
  check(classic.length >= 1 && find(/^jelly-board-/).length === 1 && find(/^IslandCanvas-/).length === 1, "classic, jelly and renderer chunks exist", { classic });
  for (const f of [...classic, ...find(/^(jelly-board|IslandCanvas|appearance-controller)-/), entry]) {
    console.log(`chunk ${f}: ${(gzipSync(text.get(f)).length / 1000).toFixed(2)} kB gzip, static imports [${statics(f).join(", ")}]`);
  }
  const startup = closure([entry, ...find(/^IslandCanvas-/), ...find(/^jelly-board-/), ...find(/^appearance-controller-/)]);
  check(classic.every((f) => !startup.has(f)), "Classic stays outside the entry, IslandCanvas, Jelly and controller dependency paths", [...startup].filter((f) => classic.includes(f)));
  check(!find(/^jelly-board-/).some((f) => closure([f]).has(classic[0])), "Jelly does not depend on Classic");
}
}

// ---- Browser -----------------------------------------------------------------------------------------------------------------
const PORT = Number(process.env.VITE_PORT) || 8199;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true, hmr: false }, logLevel: "error" });
await vite.listen();
rooms = mkdtempSync(path.join(tmpdir(), "emberisle-760-rooms-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], { cwd: new URL("../server/", import.meta.url), env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, RESULTS_DIR: `${rooms}/results` } });
const hostPort = await new Promise((resolve, reject) => {
  host.on("error", reject);
  host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
  host.on("exit", (code) => reject(new Error(`host exited ${code}`)));
});
const base = `http://127.0.0.1:${PORT}/`;
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const KEY = "emberisle-board-look";

const open = async ({ width = 1280, height = 720, init, url = base, reducedMotion = "no-preference", storage = {} } = {}) => {
  const ctx = await browser.newContext({ viewport: { width, height }, reducedMotion, hasTouch: width < 700, isMobile: width < 700 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|could not load|net::ERR/i.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(([entries, extra]) => {
    for (const [k, v] of Object.entries(entries)) if (!sessionStorage.getItem(`seeded:${k}`)) { localStorage.setItem(k, v); sessionStorage.setItem(`seeded:${k}`, "1"); }
    if (extra) new Function(extra)();
  }, [{ "emberisle-water": "simple", "emberisle-jelly": "lite", ...storage }, init ?? ""]);
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0, null, { timeout: 120_000 });
  return page;
};
const status = (page) => page.evaluate(() => ({ ...window.__isle.landStatus, store: window.__emberisle.getState().boardLook }));
const settled = (page, look, timeout = 180_000) => page.waitForFunction((l) => {
  const s = window.__isle.landStatus;
  return s.requested === l && s.displayed === l && s.ready && !s.loading && !s.error;
}, look, { timeout });
const openMenu = async (page) => {
  await page.getByRole("button", { name: "Table menu" }).click();
  const menu = page.getByRole("dialog", { name: "Table menu" });
  await menu.waitFor();
  return menu;
};
const camera = (page) => page.evaluate(() => JSON.stringify([window.__isle.cam().matrixWorld.elements, window.__isle.cam().projectionMatrix.elements]));
const focus = process.env.CLASSIC_BOARD_CASE ?? "";

// #1949: the effect cleanup's clear is a microtask. A remount starts the next load before that clear runs.
const proveFailedRemount = async () => {
  const page = await open({ width: 390, height: 844 });
  await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
  await settled(page, "jelly");
  await page.route("**/src/lib/scene/classic-board.ts*", (route) => route.abort());
  const menu = await openMenu(page);
  await menu.getByRole("group", { name: "Board" }).getByRole("button", { name: "Classic" }).click();
  await menu.getByRole("alert").waitFor({ timeout: 60_000 });
  check((await menu.getByRole("alert").textContent()) === "Classic could not load", "a failed Classic load is on screen before the canvas unmounts");
  const result = await page.evaluate(async () => {
    const canvas = document.querySelector("canvas");
    const fk = Object.keys(canvas).find((k) => k.startsWith("__reactFiber$"));
    let fiber = canvas[fk];
    while (fiber && fiber.type?.name !== "ClientCanvas") fiber = fiber.return;
    if (!fiber || fiber.type?.name !== "ClientCanvas") return { error: "no ClientCanvas" };
    const dispatch = fiber.memoizedState.queue.dispatch;
    const Island = fiber.memoizedState.memoizedState;
    const reactDomUrl = performance.getEntriesByType("resource").map((e) => e.name).find((n) => /\/react-dom\.js(?:\?|$)/.test(n));
    const reactDom = await import(reactDomUrl);
    const flushSync = reactDom.flushSync || reactDom.default?.flushSync;
    if (typeof flushSync !== "function") return { error: "no flushSync", reactDomUrl, keys: Object.keys(reactDom) };
    flushSync(() => dispatch(null));
    await new Promise((r) => setTimeout(r, 0));
    const afterUnmount = window.__emberisle.getState().boardFail?.text ?? null;
    const alertWhileDown = document.querySelector("[role=dialog] [role=alert]")?.textContent ?? null;
    flushSync(() => dispatch(() => Island));
    const started = performance.now();
    let alert = null;
    let called = 0;
    let previous = null;
    while (performance.now() - started < 8000) {
      alert = document.querySelector("[role=dialog] [role=alert]")?.textContent ?? null;
      const fail = window.__emberisle.getState().boardFail;
      const isle = window.__isle;
      if (alert === "Classic could not load" && fail && isle && !isle.stopped) {
        const orig = isle.retryLandLook.bind(isle);
        isle.retryLandLook = () => { called++; return orig(); };
        previous = fail.retry;
        fail.retry();
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    let refailed = false;
    const again = performance.now();
    while (previous && performance.now() - again < 8000) {
      const next = window.__emberisle.getState().boardFail;
      if (next && next.text === "Classic could not load" && next.retry !== previous) {
        refailed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return { afterUnmount, alertWhileDown, alert, called, refailed };
  });
  check(result.afterUnmount === null && result.alertWhileDown === null && result.alert === "Classic could not load" && result.called === 1, "unmount during a failed load, remount, and the new failure still shows", result);
  // The counted retry still had the chunk aborted. Its failure is a new boardFail; the renderer's own
  // retry waits 4s. Unblock first and press Retry on the page so this load is the one that must finish.
  check(result.refailed === true, "the live retry, while the chunk is still aborted, shows the failure again", result);
  await page.unroute("**/src/lib/scene/classic-board.ts*");
  await page.getByRole("dialog", { name: "Table menu" }).getByRole("button", { name: "Retry" }).click();
  await settled(page, "classic");
  const loaded = await status(page);
  const stopped = await page.evaluate(() => window.__isle?.stopped === true);
  check(loaded.displayed === "classic" && loaded.requested === "classic" && loaded.ready && !loaded.error && !loaded.loading && stopped === false, "Classic, chosen again with the chunk unblocked, loads on the live renderer", { ...loaded, stopped });
  await page.context().close();
};

const proveCost = async () => {
// Cost: five interleaved runs of Classic lite and Jelly lite on one page (#1950: five, not three, so one noisy burst cannot decide).
// CLASSIC_SLOW_PCT=20 is the control: before the runs, a spin per Classic frame is calibrated until Classic's measured mean is at least 20% above
// its own unslowed mean (then 25% more spin) (a spin overlaps GPU work, so spin time and slowdown are not proportional). The gate must then fail.
{
  const page = await open();
  await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
  await settled(page, "jelly");
  const slowPct = Number(process.env.CLASSIC_SLOW_PCT) || 0;
  let spinMs = 0;
  const sample = async (look) => {
    await page.evaluate((l) => window.__emberisle.getState().setBoardLook(l), look);
    await settled(page, look);
    await page.waitForTimeout(1500);
    const spin = look === "classic" ? spinMs : 0;
    return page.evaluate((spinFor) => new Promise((resolve) => {
      const times = [];
      const tick = (t) => { times.push(t); if (spinFor) { const end = performance.now() + spinFor; while (performance.now() < end); } if (t - times[0] < 6000) requestAnimationFrame(tick); else { const n = times.length - 1; resolve({ mean: (times[n] - times[0]) / n, n }); } };
      requestAnimationFrame(tick);
    }), spin);
  };
  if (slowPct) {
    await sample("classic"); // warm-up: the first sample after a switch is inflated
    const base = (await sample("classic")).mean, target = base * (1 + slowPct / 100);
    spinMs = base * 0.2;
    for (let i = 0; i < 12; i++) {
      const got = (await sample("classic")).mean;
      console.log(`control calibration ${i}: spin ${spinMs.toFixed(1)} ms, Classic mean ${got.toFixed(1)} ms, target ${target.toFixed(1)} ms (unslowed ${base.toFixed(1)} ms)`);
      if (got >= target) { spinMs *= 1.25; break; } // at least 20% slower, with a margin for run-to-run noise
      spinMs += Math.max(2, target - got);
    }
  }
  const runs = { jelly: [], classic: [] };
  for (let i = 0; i < 5; i++) for (const look of i % 2 ? ["classic", "jelly"] : ["jelly", "classic"]) runs[look].push(await sample(look));
  const med = (xs) => [...xs].sort((a, b) => a - b)[2];
  for (const look of ["jelly", "classic"]) console.log(`${look} lite: ${runs[look].map((r) => `mean ${r.mean.toFixed(1)} (${r.n} frames)`).join(" | ")}`);
  {
    const j = med(runs.jelly.map((r) => r.mean)), c = med(runs.classic.map((r) => r.mean));
    check(c <= j * 1.1, `Classic lite mean frame interval ${c.toFixed(1)} ms within 10% of Jelly lite ${j.toFixed(1)} ms`);
  }
  await page.context().close();
}
};

try {
  if (focus === "cost") await proveCost();
  else {
  await proveFailedRemount();
  if (focus !== "1949") {
  // Storage: missing, invalid, valid, blocked read, blocked write.
  {
    let page = await open();
    check((await status(page)).requested === "jelly" && (await status(page)).store === "jelly", "missing storage requests Jelly");
    await settled(page, "jelly");
    await page.context().close();
    page = await open({ storage: { [KEY]: "sparkle" } });
    await settled(page, "jelly");
    check((await status(page)).store === "jelly", "an invalid stored value means Jelly");
    await page.context().close();
    page = await open({ storage: { [KEY]: "classic" } });
    await settled(page, "classic");
    check((await status(page)).displayed === "classic", "a stored Classic choice is requested at startup and displayed");
    await page.reload();
    await page.waitForFunction(() => window.__isle?.renders > 0);
    await settled(page, "classic");
    check(true, "reload keeps Classic");
    await page.context().close();
    page = await open({ init: "Storage.prototype.getItem = function (k) { if (k === 'emberisle-board-look') throw new Error('blocked'); return Object.getPrototypeOf(this).constructor === Storage ? this[k] ?? null : null; };", storage: { [KEY]: "classic" } });
    await settled(page, "jelly");
    check((await status(page)).store === "jelly", "blocked read means Jelly");
    await page.context().close();
    page = await open({ init: "Storage.prototype.setItem = function (k, v) { if (k === 'emberisle-board-look') throw new Error('blocked'); this[k] = v; };" });
    await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
    let menu = await openMenu(page);
    await menu.getByRole("group", { name: "Board" }).getByRole("button", { name: "Classic" }).click();
    await settled(page, "classic");
    check((await status(page)).store === "classic", "blocked write still lets the page choose Classic");
    await page.getByRole("button", { name: "Close" }).first().click().catch(() => page.keyboard.press("Escape"));
    await page.evaluate(() => { window.__emberisle.getState().goTitle(); window.__emberisle.getState().startHotseat(3); });
    await settled(page, "classic");
    check(true, "a new game and a remount of the board keep the session choice");
    await page.context().close();
  }

  // Menu at the four sizes.
  for (const [width, height] of [[320, 568], [440, 956], [956, 440], [1280, 720]]) {
    const tag = `${width}x${height}`;
    const page = await open({ width, height });
    await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
    await settled(page, "jelly");
    const menu = await openMenu(page);
    const row = menu.getByRole("group", { name: "Board" });
    await row.waitFor();
    const geometry = await menu.evaluate((el) => {
      const rect = (e) => e.getBoundingClientRect();
      const panel = rect(el);
      const group = (n) => el.querySelector(`[role=group][aria-label=${n}]`);
      const board = group("Board");
      const buttons = [...board.querySelectorAll("button")];
      const columns = (g) => [...g.querySelectorAll("button > svg:first-child, .menu-value > svg")].flatMap((x) => [Math.round(rect(x).left), Math.round(rect(x).right)]);
      const water = rect(group("Water")), view = rect(group("View")), b = rect(board);
      return {
        labels: buttons.map((x) => x.textContent.trim()),
        said: buttons.map((x) => x.getAttribute("aria-label")),
        sizes: buttons.map((x) => [Math.round(rect(x).width), Math.round(rect(x).height)]),
        inside: buttons.every((x) => rect(x).left >= panel.left - 1 && rect(x).right <= panel.right + 1),
        order: water.top < view.top && view.top < b.top,
        sameEdges: Math.abs(b.left - view.left) < 1 && Math.abs(b.right - view.right) < 1,
        columns: columns(board),
        viewColumns: columns(group("View")),
      };
    });
    check(JSON.stringify(geometry.labels) === '["Board Jelly"]' && JSON.stringify(geometry.said) === '["Board: Jelly. Switch to Classic."]', `${tag}: Board shows Jelly and offers Classic`, geometry);
    check(geometry.sizes.every(([w, h]) => w >= 44 && h >= 44), `${tag}: Board targets are 44 px`, geometry.sizes);
    check(geometry.inside && geometry.order && geometry.sameEdges && geometry.columns.length === 4 && JSON.stringify(geometry.columns) === JSON.stringify(geometry.viewColumns), `${tag}: Board sits under View inside the panel on the same columns`, geometry);
    await row.getByRole("button", { name: "Classic" }).scrollIntoViewIfNeeded();
    await page.keyboard.press("Shift");
    await row.getByRole("button", { name: "Classic" }).focus();
    check(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Board: Jelly. Switch to Classic.", `${tag}: the switch to Classic takes focus`);
    const outline = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return `${s.outlineStyle}|${s.boxShadow}`; });
    check(!/^none\|none$/.test(outline), `${tag}: the focused choice shows a focus treatment`, outline);
    const before = await camera(page);
    await row.getByRole("button", { name: "Classic" }).click();
    await settled(page, "classic");
    check(await camera(page) === before, `${tag}: switching to Classic leaves the camera unchanged`);
    check(await page.evaluate((k) => localStorage.getItem(k), KEY) === "classic", `${tag}: the choice is stored`);
    check((await row.textContent()).trim() === "Board Classic" && await row.getByRole("button").getAttribute("aria-label") === "Board: Classic. Switch to Jelly.", `${tag}: only Classic is shown`);
    await row.getByRole("button", { name: "Jelly" }).click();
    await settled(page, "jelly");
    check(await camera(page) === before, `${tag}: back to Jelly leaves the camera unchanged`);
    await page.context().close();
  }

  // Quality, camera, water and reduced motion, each with an explicit Classic request.
  for (const quality of ["lite", "full"]) for (const water of ["simple", "crystal"]) for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await open({ reducedMotion, storage: { "emberisle-jelly": quality, "emberisle-water": water, [KEY]: "classic" } });
    await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
    await settled(page, "classic");
    for (const view of ["diorama", "overhead"]) {
      await page.evaluate((v) => window.__emberisle.getState().setViewChoice(v), view);
      await page.waitForFunction((v) => window.__isle.view === v || window.__emberisle.getState().playView === v, view);
      const s = await status(page);
      check(s.displayed === "classic" && s.quality === quality && s.ready && !s.error && !s.loading, `Classic ${quality}, ${water} water, ${view}, motion ${reducedMotion}: displayed, ready, no error`, s);
    }
    await page.context().close();
  }

  // Failure and Retry.
  for (const [width, height] of [[320, 568], [390, 844]]) {
    const page = await open({ width, height });
    await page.evaluate(() => window.__emberisle.getState().startHotseat(3));
    await settled(page, "jelly");
    await page.route("**/src/lib/scene/classic-board.ts*", (route) => route.abort());
    const menu = await openMenu(page);
    await menu.getByRole("group", { name: "Board" }).getByRole("button", { name: "Classic" }).click();
    const message = menu.getByRole("alert");
    await message.waitFor({ timeout: 60_000 });
    check((await message.textContent()) === "Classic could not load", "a failed Classic import says so in the menu row");
    const retry = menu.getByRole("button", { name: "Retry" });
    const box = await menu.evaluate((el) => {
      const r = (e) => e.getBoundingClientRect();
      const row = el.querySelector("[role=group][aria-label=Board]");
      const [toggle] = [...row.querySelectorAll("button")];
      const inner = r(toggle).right - parseFloat(getComputedStyle(toggle).paddingRight);
      const alert = row.querySelector("[role=alert]"), retry = [...row.querySelectorAll("button")].find((b) => b.textContent === "Retry");
      return { gap: r(alert).top - r(toggle).bottom, retryGap: r(retry).top - r(toggle).bottom, retryH: r(retry).height, retryW: r(retry).width, retryRight: r(retry).right - parseFloat(getComputedStyle(retry).paddingRight) - inner, alertLeft: r(alert).left - r(toggle.querySelector("svg")).left, color: getComputedStyle(alert).color, danger: (() => { const t = document.createElement("i"); t.className = "text-danger"; el.append(t); const c = getComputedStyle(t).color; t.remove(); return c; })(), panelRight: r(el).right - r(retry).right };
    });
    check(box.gap >= 8 && box.retryGap >= 8 && box.retryH >= 44 && box.retryW >= 44 && Math.abs(box.retryRight) < 1 && Math.abs(box.alertLeft) < 1 && box.color === box.danger && box.panelRight >= -1, "the error line sits 8 px under the row, left-aligned with its icon, in the danger colour, with a 44 px Retry ending where the value ends", box);
    if (process.env.SHOTS) await retry.scrollIntoViewIfNeeded(), await page.screenshot({ path: path.join(process.env.SHOTS, `failure-${width}x${height}.png`) });
    const s = await status(page);
    check(s.displayed === "jelly" && s.requested === "classic" && s.store === "classic", "Jelly stays visible and the stored choice is kept", s);
    await page.unroute("**/src/lib/scene/classic-board.ts*");
    await retry.click();
    await settled(page, "classic");
    check(await message.count() === 0 && await retry.count() === 0, "Retry recovers Classic and clears the message");
    await page.context().close();
  }

  // Two clients in one room.
  {
    const url = `${base}?host=ws://127.0.0.1:${hostPort}`;
    const a = await open({ url });
    // Page A opens its socket in hostTable(), before the listeners below, so they never count it.
    const heardA = { in: 0, out: 0 };
    a.on("websocket", (ws) => { ws.on("framereceived", () => heardA.in++); ws.on("framesent", () => heardA.out++); });
    await a.evaluate(() => window.__emberisle.getState().hostTable());
    await a.getByTestId("lobby-card").waitFor();
    const code = (await a.getByTestId("table-code").textContent()).trim();
    const b = await open({ url, width: 390, height: 844 });
    const frames = { a: { in: 0, out: 0 }, b: { in: 0, out: 0 } };
    for (const [name, page] of [["a", a], ["b", b]]) {
      page.on("websocket", (ws) => { ws.on("framereceived", () => frames[name].in++); ws.on("framesent", () => frames[name].out++); });
    }
    await b.evaluate((c) => window.__emberisle.getState().joinTable(c), code);
    await b.getByTestId("lobby-card").waitFor();
    await a.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await a.evaluate(() => window.__emberisle.getState().addBot());
    await a.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
    await b.evaluate(() => window.__emberisle.getState().setReady(true));
    await a.getByRole("button", { name: "Ready", exact: true }).click();
    await a.getByRole("button", { name: "Start", exact: true }).click();
    await Promise.all([a, b].map((p) => p.waitForFunction(() => window.__emberisle.getState().screen === "play" && window.__emberisle.getState().state)));
    await Promise.all([a, b].map((p) => settled(p, "jelly")));
    const canon = (p) => p.evaluate(() => { const g = window.__emberisle.getState().state; return JSON.stringify([g.seq, g.phase, g.current, g.hexes, g.vertices, g.edges, g.players.map((q) => q.id)]); });
    const same = await canon(a) === await canon(b);
    const before = JSON.stringify(frames);
    const beforeA = JSON.stringify(heardA);
    await b.evaluate(() => window.__emberisle.getState().setBoardLook("classic"));
    await settled(b, "classic");
    await a.waitForTimeout(1000);
    check(JSON.stringify(frames) === before, "choosing a look sends and receives no network message", { before, after: frames });
    check(heardA.in > 0 && heardA.out > 0 && frames.b.in > 0 && frames.b.out > 0, "both pages' messages were being counted", { a: heardA, b: frames.b });
    check(JSON.stringify(heardA) === beforeA, "the host's page sends and receives nothing either", { before: beforeA, after: heardA });
    check(same && await canon(a) === await canon(b), "canonical state is identical in both clients");
    const [sa, sb] = [await status(a), await status(b)];
    check(sa.displayed === "jelly" && sb.displayed === "classic" && sa.store === "jelly" && sb.store === "classic", "the two clients show different looks in one room", { sa, sb });
    await a.context().close();
    await b.context().close();
  }

  await proveCost();
  }
  }
  check(errors.length === 0, "no page or console errors", errors);
  console.log("classic-board-prove: ok");
} finally {
  await browser.close();
  host.kill();
  await vite.close();
  removeTemps();
}
