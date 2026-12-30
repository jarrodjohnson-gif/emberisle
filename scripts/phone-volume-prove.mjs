// #3156: iPhones and iPads ignore HTMLMediaElement.volume, so there sound-gain.ts sets every level through Web Audio.
// Headless Chromium on the title, with `volume` made to ignore writes in two ways:
// - "late": a write reads back at first and is undone in a later task, as WebKit's setVolume does;
// - "fixed": it always reads 1.
// A level is the output of the element's gain node over its input, both measured on the running sound. An element with no gain
// node counts at its own real volume, which is 1 on such a page. Checked:
// - music plays at 0.12, dips to 0.036 under a sting, and follows All sound, Music and mute; game sounds, board touches and
//   the soundboard follow their own sliders; a silenced sting does not dip the music;
// - the first tap or key starts the music, which is never heard above its level before it joins; it is held for 1.5 s at most;
// - the track still loops, and a clip starts in the same task as its request;
// - a context that starts a moment after a gesture, and only in one, as on an iPhone, still gets every level;
// - after an interrupted context (stood in for by suspend()) the next press brings the sound back, and so does a hidden page's
//   return; a page that was muted from the start makes no context until it is unmuted;
// - on a slow line the music's element has no file at first (#3176): when the file comes, long after the press, it still plays,
//   and it fades in through Web Audio, never above its level;
// - with no Web Audio, or a context that never runs, clips and music play on as they are;
// - where `volume` works, no element goes through Web Audio, the chunk is not fetched, and the levels are the elements' own.
// This is a stand-in for an iPhone, not a test on one. Zero console errors. Run: npm run phone-volume-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 18757;
const TRACK = "old_tower_inn_loop.mp3";
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch();
const errors = [];
const failures = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await sleep(50);
  }
  throw new Error(`timed out: ${what}`);
}

function setup({ lock, audio, muted, slowLine }) {
  if (muted) localStorage.setItem("emberisle-muted", "1");
  if (slowLine) performance.getEntriesByType = (type) => (type === "navigation" ? [{ requestStart: 0, responseStart: 300 }] : []);
  window.__audios = [];
  window.__ctxs = [];
  window.__joins = new Map();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__gesture = false;
  // Each time the music is let go: its level just before, and how long after the first press.
  window.__holds = [];
  let pressed;
  for (const type of ["pointerup", "click", "keydown"]) window.addEventListener(type, () => { pressed ??= performance.now(); window.__gesture = true; setTimeout(() => { window.__gesture = false; }, 0); }, { capture: true });
  const RealAudio = window.Audio;
  window.Audio = function (src) {
    const a = new RealAudio(src);
    window.__audios.push(a);
    return a;
  };
  const proto = HTMLMediaElement.prototype;
  // The loudest the music has been while it was not in Web Audio.
  window.__raw = 0;
  setInterval(() => { for (const a of window.__audios) if (a.loop && !a.paused && !a.muted && !window.__joins.has(a)) window.__raw = Math.max(window.__raw, window.__realVolume(a)); }, 4);
  if (lock) {
    // WebKit's rule, kept here for the music alone (this proof asks for clips outside a gesture): sound starts only from a play() inside a gesture (a pointerdown is none on a touch screen). A muted
    // element may play without one, and is paused when it is unmuted, unless it has had a play() inside a gesture.
    const allowed = new WeakSet();
    const play = proto.play;
    proto.play = function () {
      if (window.__gesture) allowed.add(this);
      return !this.loop || allowed.has(this) || this.muted ? play.call(this) : Promise.reject(new DOMException("refused", "NotAllowedError"));
    };
    const muting = Object.getOwnPropertyDescriptor(proto, "muted");
    Object.defineProperty(proto, "muted", {
      configurable: true,
      get: muting.get,
      set(v) { if (!v && this.loop && this.muted) window.__holds.push({ level: window.__level(this.src), after: performance.now() - pressed }); muting.set.call(this, v); if (!v && this.loop && !allowed.has(this) && !window.__gesture) this.pause(); },
    });
  }
  const real = Object.getOwnPropertyDescriptor(proto, "volume");
  window.__realVolume = (a) => real.get.call(a);
  if (lock) {
    const shown = new WeakMap();
    Object.defineProperty(proto, "volume", {
      configurable: true,
      get() { return shown.get(this) ?? 1; },
      set(v) {
        if (lock === "fixed") return;
        shown.set(this, v);
        setTimeout(() => shown.delete(this), 0);
      },
    });
  }
  if (audio === "none") {
    delete window.AudioContext;
    delete window.webkitAudioContext;
    return;
  }
  // The "slow" context runs 2.5 s after it was asked to, and not before the proof has heard the music without it.
  let go;
  const heardWithout = new Promise((r) => { go = r; });
  window.__letRun = () => go();
  const Real = window.AudioContext;
  window.AudioContext = class extends Real {
    constructor(...args) {
      super(...args);
      window.__ctxs.push(this);
    }
    // As on an iPhone: a context starts only inside a gesture, and a moment later than it was asked to.
    get state() { return this.__runs ? super.state : "suspended"; }
    resume() {
      if (audio === "refused" || !window.__gesture) return Promise.reject(new DOMException("refused", "NotAllowedError"));
      return super.resume().then(() => (audio === "slow" ? Promise.all([sleep(2500), heardWithout]) : sleep(150))).then(() => { this.__runs = true; this.dispatchEvent(new Event("statechange")); });
    }
    suspend() { this.__runs = false; return super.suspend(); }
    createMediaElementSource(el) {
      const source = super.createMediaElementSource(el);
      const meter = () => { const m = new AnalyserNode(this, { fftSize: 4096 }); return m; };
      const join = { ctx: this, into: meter(), out: meter() };
      source.connect(join.into);
      const connect = source.connect.bind(source);
      source.connect = (node, ...rest) => { join.gain = node; node.connect(join.out); return connect(node, ...rest); };
      window.__joins.set(el, join);
      return source;
    }
  };
  // What a player hears of a clip now: null when it is not playing, or no sound is in it at this moment.
  window.__level = (file) => {
    const a = window.__audios.find((x) => x.src.endsWith(file));
    if (!a || a.paused || a.ended) return null;
    const join = window.__joins.get(a);
    if (!join) return a.muted ? 0 : window.__realVolume(a);
    if (join.ctx.state !== "running") return 0;
    const read = (m) => { const d = new Float32Array(m.fftSize); m.getFloatTimeDomainData(d); return d; };
    // Both meters must hear the same stretch of sound. The sound runs on between two reads, so on a busy machine the second
    // can be of a louder part, and the level then reads too high (#3542). A look counts only if the first has not moved on.
    for (let tries = 0; tries < 20; tries++) {
      const before = read(join.into);
      const out = read(join.out);
      if (!read(join.into).every((v, i) => v === before[i])) continue;
      const into = Math.hypot(...before);
      return into > 0.01 ? Math.hypot(...out) / into : null;
    }
    return null;
  };
}

async function open(how, { press = true, slowChunk = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 640, height: 400 } });
  const page = await context.newPage();
  const requests = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  let release = () => {};
  if (slowChunk) {
    const gate = new Promise((r) => { release = r; });
    await page.route("**/sound-gain.ts*", async (route) => { await gate; await route.continue(); });
  }
  // The chunk is in place once it listens for presses; its listener is the one that calls wake().
  await page.addInitScript(() => {
    const listen = window.addEventListener;
    window.addEventListener = function (type, fn, how) { if (type === "touchend" && String(fn).includes("wake")) window.__gainLoaded = true; return listen.call(window, type, fn, how); };
  });
  await page.addInitScript(setup, how);
  if (how.audio === "none") await page.addInitScript(() => { window.__level = (f) => { const a = window.__audios.find((x) => x.src.endsWith(f)); return !a || a.paused ? null : a.muted ? 0 : window.__realVolume(a); }; });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle);
  await page.evaluate(async () => { window.S = await import("/src/lib/sound.ts"); window.M = await import("/src/lib/sound-settings.ts"); });
  await sleep(400); // the page's own look at `volume` waits 100 ms
  // #3543: a press starts the context only when the chunk is there to hear it. On a slow machine it can take longer than the wait above.
  if (how.lock && how.audio !== "none" && !slowChunk) await page.waitForFunction(() => window.__gainLoaded, undefined, { timeout: 10_000 });
  if (press) await page.keyboard.press("Shift");
  const level = (file) => page.evaluate((f) => window.__level(f), file);
  // #3534: a clip that a step measures more than once repeats until the step stops it, so a slow machine can't look after its end.
  const keepOn = (file) => page.evaluate((f) => { window.__audios.find((x) => x.src.endsWith(f)).loop = true; }, file);
  // What a failed look says besides the level: a clip that never started, ran out, or has no sound yet all measure null.
  const state = (file) => page.evaluate((f) => { const a = window.__audios.find((x) => x.src.endsWith(f)); return a ? `paused ${a.paused}, ended ${a.ended}, at ${a.currentTime.toFixed(2)} of ${a.duration} s, ready ${a.readyState}` : "never asked to play"; }, file);
  let last;
  const look = (file, want, what) =>
    until(async () => { last = await level(file); return last !== null && Math.abs(last - want) <= Math.max(0.0005, want * 0.03); }, `${what}: ${file} at ${want}`)
      .catch((e) => { throw new Error(`${e.message}, heard ${last}`); });
  const heard = (file, want, what) => look(file, want, what).catch(async (e) => { throw new Error(`${e.message} (${await state(file)})`); });
  const S = (fn, ...a) => page.evaluate(([f, x]) => window.S[f](...x), [fn, a]);
  const M = (fn, ...a) => page.evaluate(([f, x]) => window.M[f](...x), [fn, a]);
  // Plays a clip again and again until its level is measured: some are shorter than the wait between two looks.
  const heardClip = async (name, file, want, what) => {
    let next = 0;
    let got = null;
    await until(async () => {
      if (Date.now() >= next) { next = Date.now() + 700; await S("play", name); }
      got = await level(file);
      return got !== null && Math.abs(got - want) <= Math.max(0.0005, want * 0.05);
    }, `${what}: ${file} at ${want}`).catch((e) => { throw new Error(`${e.message}, heard ${got}`); });
  };
  return { page, context, requests, level, heard, heardClip, keepOn, S, M, release };
}

async function run(what, how, opts, body) {
  const t = await open(how, opts);
  try {
    await body(t);
    console.log(`ok ${what}`);
  } catch (e) {
    failures.push(what);
    console.log(`FAIL ${what}: ${e.message.split("\n")[0]}`);
  } finally {
    await t.context.close();
  }
}

// The same levels are asked of a page whose `volume` works and of the two that ignore it.
async function sliders({ level, heard, heardClip, keepOn, S, M }) {
  await heard(TRACK, 0.12, "music at 100%");
  await S("play", "game_start");
  await heard("game_start.mp3", 1, "the sting");
  await keepOn("game_start.mp3");
  await heard(TRACK, 0.036, "music dips under it");
  await M("setMasterVolume", 0.5);
  await heard("game_start.mp3", 0.5, "All sound 50%, on a playing clip");
  await heard(TRACK, 0.018, "All sound 50%, on dipped music");
  await S("stop", "game_start");
  await heard(TRACK, 0.06, "the dip ends");
  await M("setCategoryVolume", "music", 0.2);
  await heard(TRACK, 0.012, "Music 20%");
  await heardClip("your_turn", "your_turn.wav", 0.5, "game sounds keep their level");
  await M("setCategoryVolume", "game", 0.4);
  await heardClip("your_turn", "your_turn.wav", 0.2, "Game sounds 40%");
  await M("setCategoryVolume", "touch", 0.6);
  await heardClip("tap_forest", "tap_forest.wav", 0.3, "Board touch 60%");
  await M("setCategoryVolume", "memes", 0.8);
  await heardClip("sb_wololo", "sb_wololo.mp3", 0.4, "Soundboard 80%");
  await S("stop", "sb_wololo");
  await M("setMasterVolume", 1);
  await M("setCategoryVolume", "music", 1);
  await S("play", "match_point");
  // A clip can start up to 150 ms after it was asked for (sound.ts paces them). Silenced before that, it never starts.
  await heard("match_point.mp3", 0.8, "match point plays");
  await keepOn("match_point.mp3");
  await heard(TRACK, 0.036, "match point dips the music");
  await M("setCategoryMuted", "memes", true);
  await heard("match_point.mp3", 0, "a silenced sting");
  await heard(TRACK, 0.12, "a silenced sting does not dip the music");
  assert.notEqual(await level("match_point.mp3"), null, "the silenced sting was still running then");
  await S("setMuted", true);
  await S("setMuted", false);
  await heard(TRACK, 0.12, "after mute and unmute");
}

let code = 0;
try {
  for (const lock of ["late", "fixed"]) await run(`${lock}: every slider, mute and the dip reach the output`, { lock }, {}, sliders);

  await run("normal: the same levels, with no element in Web Audio and no chunk fetched", {}, {}, async (t) => {
    await sliders(t);
    assert.equal(await t.page.evaluate(() => window.__joins.size), 0, "no element goes through Web Audio");
    assert.ok(!t.requests.some((r) => r.includes("sound-gain")), "sound-gain is not fetched");
  });

  for (const press of ["tap", "key"]) await run(`the first ${press}: the music starts with it, and is never above its level`, { lock: "late" }, { press: false }, async ({ heard, page }) => {
    if (press === "key") await page.keyboard.press("Shift");
    else await page.mouse.click(5, 5);
    await heard(TRACK, 0.12, "from the first press");
    assert.equal(await page.evaluate(() => window.__raw), 0, "no music outside Web Audio");
  });

  await run("late music on a slow line: it plays when its file comes, and fades in to its level", { lock: "late", slowLine: true }, { press: false }, async ({ page }) => {
    let send;
    const gate = new Promise((r) => { send = r; });
    await page.route(`**/${TRACK}`, async (route) => { await gate; await route.continue(); });
    // The pieces are asked for only once the board is drawn.
    await page.evaluate(async () => { (await import("/src/lib/lazy.ts")).boot.scenes = true; });
    await page.mouse.click(5, 5);
    await sleep(2000); // longer than a hold lasts, and long after the gesture ended
    const music = () => page.evaluate(() => { const a = window.__audios.find((x) => x.loop); return { src: a.src, paused: a.paused, muted: a.muted, joined: window.__joins.has(a) }; });
    assert.deepEqual(await music(), { src: "", paused: false, muted: false, joined: true }, "asked to play in the press, and joined, before it has a file");
    await page.evaluate(() => {
      const a = window.__audios.find((x) => x.loop);
      window.__rise = [];
      window.__set = []; // the level the game itself set, with no meter in between
      a.addEventListener("timeupdate", () => { const l = window.__level(a.src); if (l !== null) window.__rise.push(l); window.__set.push(window.__joins.get(a).gain.gain.value); });
    });
    send();
    await until(() => page.evaluate(() => Math.abs(window.__rise.at(-1) - 0.12) < 0.004), "the music reaches its level", 30_000);
    const rise = await page.evaluate(() => window.__rise);
    assert.ok(rise[0] < 0.03, `it starts near silent, not at ${rise[0]}`);
    assert.ok(Math.max(...rise) < 0.13, `never above its level (${Math.max(...rise)})`);
    const set = await page.evaluate(() => window.__set);
    assert.ok(Math.max(...set) < 0.1201, `never set above its level (${Math.max(...set)})`);
    assert.ok(rise.filter((l) => l > 0.02 && l < 0.1).length >= 5, `it rises in steps (${rise.map((l) => l.toFixed(3)).join(" ")})`);
    assert.equal(await page.evaluate(() => window.__raw), 0, "no music outside Web Audio");
  });

  await run("a context that runs only after 2.5 s: the music plays as it is, then at its level", { lock: "late", audio: "slow" }, {}, async ({ heard, page }) => {
    await heard(TRACK, 1, "not held for ever");
    // The page noted the hold as it ended, so a slow machine cannot look too late.
    const holds = await page.evaluate(() => window.__holds);
    assert.equal(holds.length, 1, "held once");
    assert.equal(holds[0].level, 0, "held at first: the music was playing, and silent");
    assert.ok(holds[0].after >= 1400, `held for 1.5 s after the press, not ${holds[0].after} ms`);
    await page.evaluate(() => window.__letRun());
    await heard(TRACK, 0.12, "once the context runs");
  });

  await run("mute silences a playing clip and the music", { lock: "late" }, {}, async ({ heard, keepOn, page, S }) => {
    await heard(TRACK, 0.12, "before");
    await S("play", "sb_wololo");
    await heard("sb_wololo.mp3", 1, "before");
    await keepOn("sb_wololo.mp3");
    await S("setMuted", true);
    await heard("sb_wololo.mp3", 0, "muted, still running out");
    assert.equal(await page.evaluate((f) => window.__audios.find((a) => a.src.endsWith(f)).paused, TRACK), true, "the music stops");
  });

  await run("the track loops, and a clip starts in the task that asks for it", { lock: "late" }, {}, async ({ heard, page }) => {
    await heard(TRACK, 0.12, "before the seam");
    await page.evaluate((f) => { const a = window.__audios.find((x) => x.src.endsWith(f)); a.currentTime = a.duration - 0.4; }, TRACK);
    await until(() => page.evaluate((f) => { const a = window.__audios.find((x) => x.src.endsWith(f)); return a.currentTime < 5 && !a.paused; }, TRACK), "the track wraps");
    await heard(TRACK, 0.12, "after the seam");
    const at = await page.evaluate(() => { window.S.play("ui_click"); const a = window.__audios.find((x) => x.src.endsWith("click_001.wav")); return { playing: !!a && !a.paused, joined: window.__joins.has(a) }; });
    assert.deepEqual(at, { playing: true, joined: true }, "ui_click plays at once, at its level");
  });

  const own = () => [...window.__joins.values()][0].ctx;
  await run("an interrupted context: the next press brings the sound back", { lock: "late" }, {}, async ({ heard, page }) => {
    await heard(TRACK, 0.12, "before");
    await page.evaluate(`(${own})().suspend()`);
    await heard(TRACK, 0, "interrupted");
    await sleep(500);
    await heard(TRACK, 0, "still interrupted, with no press");
    await page.keyboard.press("Shift"); // it makes no sound of its own, as a tap on the sea does
    await heard(TRACK, 0.12, "after a press");
  });

  await run("a hidden page: the music and its level return with it", { lock: "late" }, {}, async ({ heard, page }) => {
    await heard(TRACK, 0.12, "before");
    const hide = (hidden) => page.evaluate((h) => {
      Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
    await hide(true);
    await page.evaluate(`(${own})().suspend()`);
    assert.equal(await page.evaluate((f) => window.__audios.find((a) => a.src.endsWith(f)).paused, TRACK), true, "the music pauses");
    await page.evaluate(() => { window.__gesture = true; }); // WebKit lets the context go on when the app is back
    await hide(false);
    await heard(TRACK, 0.12, "on the return");
  });

  await run("saved mute: no context for it until it is unmuted", { lock: "late", muted: true }, {}, async ({ heard, page }) => {
    await page.mouse.click(5, 5);
    await sleep(300);
    assert.equal(await page.evaluate(() => window.__ctxs.length), 0, "no context while muted");
    // The press itself still finds the page muted; the button's click unmutes it.
    await page.evaluate(() => window.addEventListener("click", () => window.S.setMuted(false), { once: true }));
    await page.mouse.click(5, 5);
    await heard(TRACK, 0.12, "unmuted by a click");
  });

  await run("the chunk arrives after the first press: what plays gets its level", { lock: "late" }, { slowChunk: true }, async ({ heard, page, release }) => {
    await heard(TRACK, 1, "before the chunk, as on main");
    const loaded = page.waitForFunction(() => window.__gainLoaded, undefined, { timeout: 10_000 });
    release();
    await loaded;
    await heard(TRACK, 0, "in place, and held until a press");
    await page.mouse.click(5, 5);
    await heard(TRACK, 0.12, "at the next press");
  });

  for (const audio of ["none", "refused"]) await run(`Web Audio ${audio}: music and clips play on as they are`, { lock: "late", audio }, {}, async ({ heard, page, S }) => {
    await heard(TRACK, 1, "music plays");
    await S("play", "sb_wololo");
    await heard("sb_wololo.mp3", 1, "a clip plays");
    assert.equal(await page.evaluate(() => window.__joins.size), 0, "nothing is joined to a context that does not run");
  });

  assert.deepEqual(errors, [], "zero console errors");
  console.log("ok zero console errors");
  assert.deepEqual(failures, [], "every case passes");
  console.log("phone-volume-prove: pass");
} catch (e) {
  console.error(e.message);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
