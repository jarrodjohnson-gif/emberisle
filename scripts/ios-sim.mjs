// The built game in real Safari on an iPhone simulator. Needs a Mac with Xcode, `npm run build` and server/node_modules.
// Run by .github/workflows/ios-sim.yml. It is a look, not a gate: no merge waits for it, so it is not a `*-prove` file.
// It opens the game, starts a practice game, places two outposts and two paths, and plays two turns.
// It saves pictures of the whole screen to test-results/ios-sim/ and prints what Safari reports about that screen.
// safaridriver is part of macOS and speaks plain WebDriver, so this adds no dependency.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

assert.equal(process.platform, "darwin", "the iPhone simulator runs only on a Mac");
assert.ok(existsSync("dist/index.html"), "no dist/index.html: run npm run build first");

const PORT = 8080;
const DRIVER = "http://127.0.0.1:4444";
const SHOTS = "test-results/ios-sim";
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
const T0 = Date.now();
const log = (what) => console.log(`${what} +${((Date.now() - T0) / 1000).toFixed(1)}s`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const simctl = (...a) => execFileSync("xcrun", ["simctl", ...a], { encoding: "utf8", timeout: 300_000 });
mkdirSync(SHOTS, { recursive: true });

// The newest iOS runtime that has a Pro Max (the largest, as webkit-prove uses), else any iPhone.
function pickPhone() {
  const { devices } = JSON.parse(simctl("list", "-j", "devices", "available"));
  const version = (runtime) => (runtime.match(/iOS-(\d+)-(\d+)/) ?? []).slice(1).reduce((n, v) => n * 100 + Number(v), 0);
  for (const runtime of Object.keys(devices).filter(version).sort((a, b) => version(b) - version(a))) {
    const phones = devices[runtime].filter((d) => d.name.startsWith("iPhone"));
    const phone = phones.filter((d) => / Pro Max$/.test(d.name)).at(-1) ?? phones.at(-1);
    if (phone) return { ...phone, runtime: runtime.split(".").at(-1) };
  }
  throw new Error("no iPhone simulator on this machine");
}

let udid;
let shot = 0;
const picture = (name) => {
  const file = path.join(SHOTS, `${String(++shot).padStart(2, "0")}-${name}.png`);
  simctl("io", udid, "screenshot", file);
  log(`picture ${file}`);
};

async function wd(method, url, body, ms = 60_000) {
  const from = Date.now();
  let res, value;
  try {
    res = await fetch(DRIVER + url, { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(ms) });
    ({ value } = await res.json());
  } finally {
    const took = Date.now() - from;
    if (took > 2000 || !res) log(`${method} ${url.split("/").slice(3).join("/") || url} took ${took} ms${res ? "" : `, no answer, safaridriver exit ${driver?.exitCode ?? driver?.signalCode ?? "none: still running"}`}`);
  }
  if (!res.ok) throw new Error(`${method} ${url}: ${value?.error}: ${value?.message}`);
  return value;
}

// A fresh safaridriver for each try: after a session timeout the old one can stop answering or exit.
let driver;
async function connect() {
  const capabilities = { alwaysMatch: { browserName: "safari", platformName: "iOS", "safari:useSimulator": true, "safari:deviceUDID": udid } };
  for (let attempt = 1; ; attempt++) {
    try {
      driver = spawn("safaridriver", ["--diagnose", "-p", "4444"], { stdio: "inherit" });
      // On a slow runner it can take well over 15 s to listen.
      for (const end = Date.now() + 90_000; !(await fetch(`${DRIVER}/status`).then((r) => r.ok, () => false)); await sleep(500))
        assert.ok(driver.exitCode === null && Date.now() < end, "safaridriver did not start");
      const s = await wd("POST", "/session", { capabilities }, 120_000);
      assert.equal(String(s.capabilities.platformName).toLowerCase(), "ios", "the session is not on iOS");
      log(`session on try ${attempt}: Safari ${s.capabilities.browserVersion}, iOS ${s.capabilities["safari:platformVersion"] ?? "?"}`);
      return `/session/${s.sessionId}`;
    } catch (e) {
      log(`session try ${attempt} failed: ${e.message}`);
      driver.kill("SIGKILL");
      if (attempt === 6) throw e;
      await sleep(10_000);
    }
  }
}

let session;
const run = (fn, ...args) => wd("POST", `${session}/execute/sync`, { script: `return (${fn}).apply(null, arguments)`, args });
async function until(what, fn, ...args) {
  for (const end = Date.now() + 60_000; ; await sleep(250)) {
    const got = await run(fn, ...args);
    if (got) return got;
    if (Date.now() > end) throw new Error(`${what} never came`);
  }
}

// Notes page errors and what each touch lands on. A navigation clears it, so it goes in after the page opens.
const listen = () => {
  window.__sim = { errors: [], clicked: null };
  addEventListener("error", (e) => window.__sim.errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => window.__sim.errors.push(String(e.reason)));
  const error = console.error;
  console.error = (...a) => (window.__sim.errors.push(a.join(" ")), error.apply(console, a));
  addEventListener("click", (e) => (window.__sim.clicked = e.target), true);
};

// safaridriver cannot put a finger on a point of the page here: its pointer actions dropped the connection when tried.
// So a tap on the 3D board is the two pointer events a finger makes, sent from script to what is at that point.
const tapAt = (x, y) =>
  run((x, y) => {
    const el = document.elementFromPoint(x, y);
    // A made-up pointer cannot be captured, and the camera controls try to.
    const capture = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = () => {};
    for (const [type, buttons] of [["pointerdown", 1], ["pointerup", 0]])
      el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, buttons }));
    Element.prototype.setPointerCapture = capture;
  }, x, y);

// Every command and how long it took, so a dropped connection shows what was slow before it.
const find = (name) => {
  const named = (el) => (el.getAttribute("aria-label") ?? el.textContent).trim() === name;
  const shown = (el) => el.getBoundingClientRect().width > 0 && !el.disabled;
  return document.querySelector(`[data-testid="${name}"]`) ?? [...document.querySelectorAll("button")].find((b) => shown(b) && named(b)) ?? null;
};
// The control must be on the screen and uncovered. Then a click from script: it checks the layout, not the finger.
let presses = 0;
async function press(name) {
  await until(`"${name}" on screen and uncovered`, `(name) => {
    const el = (${find})(name);
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    if (!(r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && el.contains(hit))) return false;
    el.click();
    return true;
  }`, name);
  presses++;
  log(`pressed ${name}`);
}

const game = () =>
  run(() => {
    const s = window.__emberisle.getState();
    const g = s.state;
    return { phase: g.phase, seq: g.seq, mine: g.current === s.localId, owed: g.discardNeeded?.[s.localId] ?? 0 };
  });
const moved = (seq) => until(`a game step after ${seq}`, (seq) => window.__emberisle.getState().state.seq > seq, seq);
const settled = () => until("a settled board", () => !!(window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide));
const waiting = () =>
  until("this player's turn", () => {
    const s = window.__emberisle.getState();
    if (s.offer && s.offer.from !== s.localId && !s.declined.includes(s.localId)) s.answerTrade(false);
    return s.state.phase !== "over" && (s.state.current === s.localId || (s.state.discardNeeded?.[s.localId] ?? 0) > 0);
  });

async function place() {
  const { seq, phase } = await game();
  for (let tries = 0; !(await run((name) => !!document.querySelector(`[data-testid="${name}"]`), "place-chip")); tries++) {
    assert.ok(tries < 5, `${phase}: five taps on a legal mark brought up no Place`);
    await settled();
    const at = await run(() => {
      const marks = window.__emberisle.getState().highlights();
      const isle = window.__isle;
      const i = isle.insets();
      const mid = { x: (i.left + innerWidth - i.right) / 2, y: (i.top + innerHeight - i.bottom) / 2 };
      return [...marks.vertices, ...marks.edges].map((id) => isle.screenOf(id)).sort((a, b) => Math.hypot(a.x - mid.x, a.y - mid.y) - Math.hypot(b.x - mid.x, b.y - mid.y))[0];
    });
    await tapAt(at.x, at.y);
    await sleep(1500);
  }
  await press("place-chip");
  await moved(seq);
}

// A 7 is answered through the store, as webkit-prove does.
const answerSeven = () =>
  run(() => {
    const s = window.__emberisle.getState();
    const g = s.state;
    let left = g.discardNeeded?.[s.localId] ?? 0;
    if (g.phase === "discard" && left > 0) {
      const resources = {};
      for (const [r, n] of Object.entries(g.players.find((p) => p.id === s.localId).resources)) {
        const take = Math.min(left, n);
        if (take) resources[r] = take;
        left -= take;
      }
      return void s.dispatch({ type: "discard", resources });
    }
    if (g.phase !== "robber" || g.current !== s.localId) return;
    s.pickHex(s.highlights().hexes[0]);
    const steal = window.__emberisle.getState().pendingSteal;
    if (steal) s.dispatch({ type: steal.kind, hexId: steal.hexId, stealFrom: steal.targets[0] });
  });

async function noErrors(step) {
  assert.deepEqual(await run(() => window.__sim.errors), [], `${step}: page errors`);
  const wide = await run(() => [document.documentElement.scrollWidth, innerWidth]);
  assert.ok(wide[0] <= wide[1], `${step}: the page is ${wide[0]} px wide on a ${wide[1]} px screen`);
  log(`ok ${step}`);
}

const screenFacts = () => {
  const probe = document.body.appendChild(document.createElement("div"));
  const read = (css) => ((probe.style.cssText = `position:fixed;visibility:hidden;height:${css}`), probe.offsetHeight);
  const facts = {
    screen: `${screen.width}x${screen.height} at ${devicePixelRatio}x`,
    page: `${innerWidth}x${innerHeight}`,
    "100svh / 100dvh / 100lvh": [read("100svh"), read("100dvh"), read("100lvh")].join(" / "),
    "safe area top / right / bottom / left": ["top", "right", "bottom", "left"].map((s) => read(`env(safe-area-inset-${s})`)).join(" / "),
    userAgent: navigator.userAgent,
  };
  probe.remove();
  return facts;
};

const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: String(PORT), ROOMS_DIR: mkdtempSync(path.join(tmpdir(), "emberisle-ios-")), TURN_MS: "600000" },
  stdio: ["ignore", "inherit", "inherit"],
});

let code = 0;
try {
  const phone = pickPhone();
  udid = phone.udid;
  log(`phone: ${phone.name}, ${phone.runtime}`);
  if (phone.state !== "Booted") simctl("boot", udid);
  simctl("bootstatus", udid, "-b");
  // Without these a new simulator's Safari can stay invisible to safaridriver. A restart reads them.
  const set = (domain, key) => simctl("spawn", udid, "defaults", "write", domain, key, "-bool", "true");
  for (const key of ["RemoteInspectorEnabled", "RemoteAutomationEnabled", "WIRRemoteAutomationEnabled"]) set("com.apple.webinspectord", key);
  for (const key of ["WebKitDeveloperExtrasEnabledPreferenceKey", "WebInspectorEnabled", "RemoteAutomationEnabled", "WebKitRemoteAutomationEnabled"]) set("com.apple.mobilesafari", key);
  // Safari's first-run tip would otherwise cover the bottom of the page.
  set("-g", "com.apple.TipKit.HideAllTips");
  simctl("shutdown", udid);
  simctl("boot", udid);
  simctl("bootstatus", udid, "-b");
  execFileSync("open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", udid]);
  // Safari running first gives safaridriver something to find.
  simctl("launch", udid, "com.apple.mobilesafari");
  await sleep(30_000);
  log("phone is up");

  session = await connect();
  await wd("POST", `${session}/url`, { url: `http://127.0.0.1:${PORT}/?sim` }, 120_000);
  await run(listen);
  await until("the loading screen's Start", `(name) => !!(${find})(name)`, "Start");
  picture("loading");
  await press("Start");
  await until("the title", () => !!document.querySelector('[data-testid="title-card"]'));
  await sleep(1500);
  picture("title");
  console.log(await run(screenFacts));
  await noErrors("title");

  await press("Play with bots");
  await until("a practice game", () => !!(window.__emberisle?.getState().state && window.__isle?.lastState));
  await settled();
  await sleep(1500);
  picture("practice-start");
  let placed = 0;
  for (;;) {
    await waiting();
    const g = await game();
    if (g.phase === "roll") break;
    if (g.phase.startsWith("setup")) {
      await place();
      placed++;
    } else {
      await press("Roll");
      await moved(g.seq);
    }
  }
  assert.equal(placed, 4, "two outposts and two paths");
  await sleep(1500);
  picture("setup-done");
  await noErrors("setup");

  for (let turn = 1; turn <= 2; turn++) {
    for (;;) {
      await waiting();
      const g = await game();
      if (g.phase === "main") break;
      if (g.owed || g.phase === "robber") await answerSeven();
      else await press("Roll");
      await moved(g.seq);
    }
    await sleep(3000);
    picture(`turn-${turn}`);
    await noErrors(`turn ${turn}`);
    const { seq } = await game();
    await press("End turn");
    await moved(seq);
  }
  log(`PASS: ${presses} buttons pressed and 4 pieces placed`);
  // Last, because it can take the driver down with it: does WebDriver's own finger work? Only reported.
  for (const pointerType of ["touch", "mouse"]) {
    const finger = [{ type: "pointerMove", duration: 0, x: 30, y: 200 }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }];
    const got = await wd("POST", `${session}/actions`, { actions: [{ type: "pointer", id: pointerType, parameters: { pointerType }, actions: finger }] }, 30_000).then(() => "accepted", (e) => `${e.message} ${e.cause?.code ?? ""}`);
    log(`WebDriver ${pointerType} actions: ${got}`);
    if (driver.exitCode !== null || got !== "accepted") break;
  }
} catch (e) {
  console.error("FAIL", e);
  if (session) console.error("page errors:", await run(() => window.__sim?.errors).catch(() => "unreadable"));
  if (udid) try { picture("failure"); } catch {}
  code = 1;
} finally {
  if (session) await wd("DELETE", session, undefined, 15_000).catch(() => {});
  driver?.kill("SIGKILL");
  host.kill("SIGKILL");
}
process.exit(code);
