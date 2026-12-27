// #3176: on a slow line the game's own files and messages go first, and the music and the sea come quietly after them.
// The built game from a real host, through a proxy that shapes the line: 50 kB/s and 300 ms there and back, like 3G.
// - with sound on, a friend's chat line takes at most 0.3 s longer than with sound off: the median of the first minute after
//   the tap, and of its first 20 s;
// - nothing of the music or the sea is asked for before the board is drawn, and then one piece at a time with a rest after each;
// - the music does play in the end, whole, byte for byte, and the sea after it; both fade in, in small steps;
// - while the music loads, the sound button looks as it does when music plays, and nothing says that music is playing;
// - a line that drops in mid-download, stays down, and comes back: the music goes on from the piece it was at;
// - muting stops the download and unmuting goes on with it;
// - the next visit plays both from the browser's cache;
// - a file the host refuses (404), one whose size is a whole number of pieces (416 past its end), and one that comes whole in
//   mid-download (200): each ends, and the sea after it plays;
// - on a fast line the tap itself starts the music from its own address, as it always did, at its full level, and the sea comes in one download.
// Draws are stubbed. Headless Chromium: how iOS treats a tap is not tested here. Needs dist/. Run: npm run quiet-music-prove
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "./proof-browser.mjs";
import { hostPort } from "./proof-host-port.mjs";

const MUSIC = "old_tower_inn_loop.mp3";
const SEA = "amb_sea.mp3";
const root = fileURLToPath(new URL("../", import.meta.url));
const bytes = (file) => readFileSync(path.join(root, "dist/audio", file)).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const ok = (what) => console.log(`ok ${what}`);
async function until(check, what, ms) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out after ${ms / 1000} s: ${what}`);
    await sleep(50);
  }
}

// One phone line shared by all its connections: one queue each way, `rate` bytes a second, `rtt` ms there and back, one more
// round trip for a new connection, and at most 64 KB of one connection under way.
function shape({ target, rate, rtt }) {
  const socks = new Set();
  const down = { q: [], busy: false, free: 0 };
  const up = { q: [], busy: false, free: 0 };
  function pump(d) {
    const it = !d.busy && d.q.shift();
    if (!it) return;
    d.busy = true;
    const now = performance.now();
    d.free = Math.max(d.free, now) + ((it.b.length + 40) / rate) * 1000;
    setTimeout(() => { d.busy = false; setTimeout(it.done, rtt / 2); pump(d); }, Math.max(0, d.free - now));
  }
  function flow(from, to, d) {
    let inflight = 0;
    let ended = false;
    const fin = () => ended && !inflight && setTimeout(() => to.end(), rtt / 2);
    from.on("data", (buf) => {
      for (let i = 0; i < buf.length; i += 1400) {
        const b = buf.subarray(i, i + 1400);
        inflight += b.length;
        d.q.push({ b, done() {
          if (!to.destroyed) to.write(b);
          setTimeout(() => { inflight -= b.length; if (inflight < 65536) from.resume(); fin(); }, rtt / 2);
        } });
      }
      if (inflight >= 65536) from.pause();
      pump(d);
    });
    from.on("end", () => { ended = true; fin(); });
  }
  const server = net.createServer({ allowHalfOpen: true, pauseOnConnect: true }, (a) => {
    socks.add(a);
    a.on("error", () => {});
    a.on("close", () => socks.delete(a));
    if (link.dropped) return a.resetAndDestroy();
    setTimeout(() => {
      const b = net.connect({ port: target, host: "127.0.0.1", allowHalfOpen: true });
      b.on("error", () => a.destroy());
      b.on("close", () => a.destroy());
      a.on("close", () => b.destroy());
      flow(a, b, up);
      flow(b, a, down);
      a.resume();
    }, rtt);
  });
  // While `dropped`, every connection is reset, the open ones at once.
  const link = {
    dropped: false,
    drop(v) { link.dropped = v; if (v) for (const s of socks) s.resetAndDestroy(); },
    close() { link.drop(true); server.close(); },
    ready: new Promise((r) => server.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${server.address().port}`))),
  };
  return link;
}

const temp = mkdtempSync(path.join(tmpdir(), "emberisle-quiet-music-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: path.join(root, "server"),
  env: { ...process.env, PORT: "0", DIST: path.join(root, "dist"), ROOMS_DIR: `${temp}/rooms`, RESULTS_DIR: `${temp}/results`, PROFILES_DIR: `${temp}/profiles`, OPEN_CAP: "100" },
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => { host.kill("SIGKILL"); rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
const links = [];
const friends = [];
let browser;
let code = 0;
try {
  const port = await hostPort(host);
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=user-gesture-required"] });

  const context = async (soundOff = false) => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await c.addInitScript((off) => {
      if (off) localStorage.setItem("emberisle-muted", "1");
      for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[fn] = function () {};
      window.__audios = [];
      const Real = window.Audio;
      const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
      window.Audio = function (...src) {
        const a = new Real(...src);
        // Every level it is given, with the time on its own clock; and the level at which it starts.
        a.__levels = [];
        Object.defineProperty(a, "volume", { get() { return get.call(this); }, set(v) { set.call(this, v); this.__levels.push([this.currentTime, v]); } });
        a.addEventListener("playing", () => { a.__startsAt ??= a.volume; });
        window.__audios.push(a);
        return a;
      };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) { if (this.loop) window.__sea = this; return start.apply(this, a); };
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (to, ...a) { if (this.loop) window.__seaGain = [to, to.gain.value]; return connect.call(this, to, ...a); };
    }, soundOff);
    return c;
  };
  // A page, and every request it makes for the two long files: { file, range, from, to (ms, or undefined), bytes (off the line) }.
  const open = async (c, url) => {
    const page = await c.newPage();
    const asked = [];
    const byId = new Map();
    const cdp = await c.newCDPSession(page);
    await cdp.send("Network.enable");
    cdp.on("Network.requestWillBeSent", (e) => {
      const file = [MUSIC, SEA].find((f) => e.request.url.endsWith(f));
      if (!file) return;
      const r = { file, range: e.request.headers.Range ?? e.request.headers.range, from: Date.now(), bytes: 0 };
      asked.push(r);
      byId.set(e.requestId, r);
    });
    cdp.on("Network.dataReceived", (e) => { const r = byId.get(e.requestId); if (r) r.bytes += e.encodedDataLength; });
    for (const end of ["loadingFinished", "loadingFailed"]) cdp.on(`Network.${end}`, (e) => { const r = byId.get(e.requestId); if (r) { r.to = Date.now(); r.failed = end === "loadingFailed"; } });
    await page.goto(url, { waitUntil: "commit" });
    return { page, asked, drawn: () => page.evaluate(() => { const m = performance.getEntriesByName("props-end")[0]; return m && performance.timeOrigin + m.startTime; }) };
  };
  const track = (page) => page.evaluate(() => {
    const a = window.__audios.find((x) => x.loop);
    return a && { src: a.src, paused: a.paused, t: a.currentTime, volume: a.volume, muted: a.muted };
  });
  const levels = (page) => page.evaluate(() => { const a = window.__audios.find((x) => x.loop); return { startsAt: a.__startsAt, set: a.__levels }; });
  const plays = async (page, ms, what) => {
    const at = await until(async () => { const a = await track(page); return a && !a.paused && a.t > 0 && a; }, `the music plays ${what}`, ms);
    await until(async () => (await track(page)).t > at.t + 0.5, `the music's clock runs ${what}`, 10_000);
    assert.equal(at.muted, false);
  };
  // Late music starts at next to nothing (one step, or two if its clock ticks first) and rises to its own level, 0.12, in small steps over some seconds, and stays there.
  const fadesIn = async (page, what) => {
    await until(async () => (await track(page)).volume === 0.12, `the music reaches its own level ${what}`, 20_000);
    await sleep(1000); // some more steps, which must change nothing
    const { startsAt, set } = await levels(page);
    assert.ok(startsAt <= 0.01, `late music starts at next to nothing ${what} (it started at ${startsAt})`);
    // From the moment it plays: before that a sting may dip the level, and nobody hears it.
    const v = [startsAt, ...set.filter((x) => x[0] > 0).map((x) => x[1])];
    // Safari lets a play() at level 0 through outside a gesture, does not unlock the element, and pauses it when the file comes.
    assert.ok(set[0][1] > 0, `late music is asked to play at a level above 0 ${what}`);
    assert.ok(set[0][1] <= 0.005, `late music is asked to play next to silent ${what} (${set[0][1]})`);
    const up = v.slice(1).map((x, i) => x - v[i]);
    assert.ok(Math.min(...up) >= 0 && Math.max(...up) <= 0.0051, `it rises in small steps ${what} (${v.map((x) => x.toFixed(3)).join(" ")})`);
    const full = set.find((x) => x[1] === 0.12)[0];
    assert.ok(full >= 3 && full <= 10, `it takes some seconds to rise ${what} (${full} s)`);
    assert.equal(v.at(-1), 0.12);
    console.log(`the music rises from ${startsAt} to 0.12 over its first ${full.toFixed(1)} s ${what}`);
  };
  const seaStart = (page) => page.evaluate(() => window.__seaGain[1]);
  // What the sound button and the browser's own media panel say.
  const says = (page) => page.evaluate(() => {
    const b = document.querySelector('[data-testid="sound-toggle"]');
    return { label: b.getAttribute("aria-label"), pressed: b.getAttribute("aria-pressed"), title: b.title, icon: b.innerHTML, busy: b.getAttribute("aria-busy"), media: navigator.mediaSession?.metadata ?? null, state: navigator.mediaSession?.playbackState, claims: /(now )?playing|music/i.test(document.body.innerText) };
  });
  const seaPlays = (page, ms, what) => until(() => page.evaluate(() => window.__sea?.context.state === "running" && Math.abs(window.__sea.buffer.duration - 20) < 0.05), `the sea plays ${what}`, ms);
  // The element's own file, against the file in the build.
  const whole = async (page) => {
    const got = await page.evaluate(async () => {
      const a = window.__audios.find((x) => x.loop);
      const file = await (await fetch(a.src)).arrayBuffer();
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256", file))];
    });
    const want = new Uint8Array(await crypto.subtle.digest("SHA-256", readFileSync(path.join(root, "dist/audio", MUSIC))));
    assert.deepEqual(got, [...want], "the music that plays is the whole file, byte for byte");
  };
  const oneAtATime = (asked) => asked.every((r, i) => !i || (asked[i - 1].to !== undefined && asked[i - 1].to <= r.from));

  // A friend at a table of their own writes a line every 1.5 s; the phone joins by link through its own slow line.
  const slow = { target: port, rate: 50_000, rtt: 300 };
  async function join(soundOff) {
    const link = shape(slow);
    links.push(link);
    const friend = new WebSocket(`ws://127.0.0.1:${port}`);
    friends.push(friend);
    const say = (m) => friend.send(JSON.stringify(m));
    const seen = { seats: [] };
    friend.addEventListener("message", ({ data }) => {
      const m = JSON.parse(String(data));
      if (m.type === "welcome") seen.code = m.code;
      if (m.type === "seats") seen.seats = m.seats;
      if (m.type === "error") console.log("host refused:", m.message);
    });
    await new Promise((resolve, reject) => { friend.addEventListener("open", resolve); friend.addEventListener("error", reject); });
    say({ type: "hello", proto: 1, caps: ["expanded", "counter", "fog", "feed"], name: "Friend" });
    await until(() => seen.code, "the friend's table opens", 10_000);
    say({ type: "addBot" });
    say({ type: "ready", value: true });
    const c = await context(soundOff);
    const phone = await open(c, `${await link.ready}/?code=${seen.code}`);
    const { page, asked } = phone;
    const waits = [];
    const cdp = await c.newCDPSession(page);
    await cdp.send("Network.enable");
    cdp.on("Network.webSocketFrameReceived", (e) => {
      const sent = /#(\d{13})#/.exec(e.response.payloadData);
      if (sent && e.response.payloadData.includes('"type":"chat"')) waits.push({ sent: Number(sent[1]), ms: Date.now() - Number(sent[1]) });
    });
    await page.getByTestId("join-table").tap({ timeout: 90_000 });
    const tap = Date.now();
    const chat = setInterval(() => say({ type: "chat", text: `#${Date.now()}#` }), 1500);
    try {
      await page.getByRole("button", { name: "Ready", exact: true }).tap({ timeout: 60_000 });
      await until(() => seen.seats.length === 3 && seen.seats.every((s) => s.ready), "the phone is ready", 30_000);
      say({ type: "start" });
      const drawn = await until(phone.drawn, "the board is drawn", 60_000);
      await page.getByTestId("turn-banner").first().waitFor({ timeout: 60_000 });
      const game = Date.now();
      await sleep(Math.max(0, tap + 60_000 - Date.now())); // the first minute, which is what this measures
      const within = (secs) => waits.filter((w) => w.sent < tap + secs * 1000).map((w) => w.ms);
      return { ...phone, c, link, tap, drawn, game, minute: within(60), start: within(20) };
    } finally {
      clearInterval(chat);
    }
  }

  // The first minute, with sound and without, side by side, each on its own line.
  const [on, off] = await Promise.all([join(false), join(true)]);
  for (const [what, p] of [["sound on", on], ["sound off", off]]) console.log(`${what}: tap to game ${p.game - p.tap} ms, median of the first 20 s ${median(p.start)} ms, of the minute ${median(p.minute)} ms, all ${p.minute.join(" ")}`);
  // The first 20 s as well: a download that runs flat out is over before the minute is, and the median would not show it.
  for (const [when, least] of [["start", 9], ["minute", 25]]) {
    assert.ok(on[when].length >= least && off[when].length >= least, `enough chat lines arrived (${when})`);
    assert.ok(median(on[when]) - median(off[when]) <= 300, `with sound on a chat line takes at most 0.3 s longer (${when}: ${median(on[when])} against ${median(off[when])} ms)`);
  }
  assert.equal(off.asked.length, 0, "with sound off nothing is asked for");
  ok(`a chat line takes ${median(on.minute)} ms with sound on and ${median(off.minute)} ms with sound off`);
  await plays(on.page, 90_000, "on a slow line");
  await whole(on.page);
  await fadesIn(on.page, "on a slow line");
  await seaPlays(on.page, 90_000, "on a slow line");
  assert.equal(await seaStart(on.page), 0, "the late sea starts at nothing");
  await until(() => on.page.evaluate(() => window.__seaGain[0].gain.value > 0.1), "the sea rises to its own level", 20_000);
  assert.ok(on.asked[0].from >= on.drawn, `nothing is asked for before the board is drawn (${Math.round(on.asked[0].from - on.drawn)} ms after it)`);
  assert.ok(on.asked.every((r) => r.range), "every request is for a piece");
  assert.ok(oneAtATime(on.asked), "one piece at a time");
  const busy = on.asked.reduce((n, r) => n + r.to - r.from, 0) / (on.asked.at(-1).to - on.asked[0].from);
  assert.ok(busy < 0.6, `the line rests between pieces (busy ${Math.round(busy * 100)}% of the time)`);
  ok(`on a slow line the music plays, whole, and then the sea, in ${on.asked.length} pieces, one at a time, after the board is drawn; both fade in`);
  await on.c.close();
  await off.c.close();

  // A line that drops: twice as fast as above, to save the proof's own time, and still slow.
  const link = shape({ ...slow, rate: 100_000 });
  links.push(link);
  const c = await context();
  const url = await link.ready;
  // This device was here before and never pressed anything: the game comes from its cache, and only the page's own round trip
  // says that the line is slow.
  const earlier = await open(c, url);
  await earlier.page.getByTestId("title-card").waitFor({ timeout: 60_000 });
  await until(earlier.drawn, "the first visit's board is drawn", 60_000);
  await earlier.page.close();
  const first = await open(c, url);
  const { page, asked } = first;
  const done = () => asked.filter((r) => r.to !== undefined && !r.failed);
  await page.getByTestId("title-card").waitFor({ timeout: 60_000 });
  await page.touchscreen.tap(8, 8);
  await until(() => done().length >= 4 && asked.at(-1).to === undefined, "four pieces came and a fifth is on its way", 60_000);
  const loading = await says(page);
  assert.equal((await track(page)).src, "", "the music is still loading");
  link.drop(true);
  const before = done().length;
  await until(() => asked.filter((r) => r.failed).length >= 2, "the lost piece is asked for again while the line is down", 20_000);
  assert.equal(done().length, before, "nothing comes while the line is down");
  link.drop(false);
  await until(() => done().length >= before + 2, "the music goes on when the line is back", 20_000);
  assert.ok(asked.every((r) => r.range), "a slow line is known as one on a return visit too: every request is for a piece");
  ok("a line that drops in mid-download: the lost piece is asked for again until the line is back");
  await page.getByTestId("sound-toggle").tap();
  await until(() => asked.at(-1).to !== undefined, "the piece under way ends", 10_000);
  const muted = asked.length;
  await sleep(4000); // longer than any rest, so a download that did not stop would show
  assert.ok(asked.length <= muted + 1, `muted: the download stops (${asked.length - muted} more pieces in 4 s)`);
  const stopped = asked.length;
  await page.getByTestId("sound-toggle").tap();
  await until(() => asked.length > stopped, "unmuted: the download goes on", 10_000);
  ok("muting stops the download and unmuting goes on with it");
  await plays(page, 60_000, "after a drop and a mute");
  await fadesIn(page, "after a drop and a mute");
  await whole(page);
  await seaPlays(page, 60_000, "after a drop and a mute");
  for (const file of [MUSIC, SEA]) {
    const starts = done().filter((r) => r.file === file).map((r) => Number(/^bytes=(\d+)-/.exec(r.range)[1]));
    assert.equal(starts[0], 0);
    assert.equal(new Set(starts).size, starts.length, `${file}: no piece came twice`);
  }
  assert.ok(oneAtATime(asked), "one piece at a time");
  ok("the music plays, whole, and then the sea; no piece came twice");

  // The next visit, on the same line with the same browser.
  await page.close();
  const next = await open(c, url);
  await next.page.getByTestId("title-card").waitFor({ timeout: 60_000 });
  await next.page.touchscreen.tap(8, 8);
  await plays(next.page, 60_000, "on the next visit");
  await fadesIn(next.page, "on the next visit");
  await seaPlays(next.page, 60_000, "on the next visit");
  const again = next.asked.reduce((n, r) => n + r.bytes, 0);
  assert.ok(again < 10_000, `the next visit downloads neither file again (${again} bytes of ${bytes(MUSIC) + bytes(SEA)})`);
  ok(`the next visit plays both from the browser's cache (${again} bytes)`);
  await c.close();

  // What the host may answer. The page takes this line for a slow one, and the music's requests are answered here.
  const song = readFileSync(path.join(root, "dist/audio", MUSIC));
  const refusals = {
    "a 404": { size: 0, answer: () => ({ status: 404 }) },
    "a file of exactly eight pieces": { size: 8 * 24576, answer: (at, end) => at < 8 * 24576 ? { status: 206, body: song.subarray(at, end) } : { status: 416 } },
    "the whole file in place of the fourth piece": { size: song.length, answer: (at, end) => at < 3 * 24576 ? { status: 206, body: song.subarray(at, end) } : { status: 200, body: song } },
  };
  for (const [what, { size, answer }] of Object.entries(refusals)) {
    const r = await context();
    await r.addInitScript(() => {
      const real = performance.getEntriesByType.bind(performance);
      performance.getEntriesByType = (type) => type === "resource" ? [{ transferSize: 100_000, duration: 2000 }] : real(type);
    });
    const { page: p, asked: a } = await open(r, "about:blank");
    await p.route(`**/${MUSIC}`, (route) => {
      const [, at, end] = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range).map(Number);
      return route.fulfill({ contentType: "audio/mpeg", ...answer(at, end + 1) });
    });
    await p.goto(`http://127.0.0.1:${port}`);
    await p.getByTestId("title-card").waitFor({ timeout: 60_000 });
    await p.touchscreen.tap(8, 8);
    await seaPlays(p, 20_000, `after ${what}`);
    const n = a.filter((x) => x.file === MUSIC).length;
    if (size) {
      await plays(p, 10_000, `after ${what}`);
      assert.equal(await p.evaluate(async () => (await (await fetch(window.__audios.find((x) => x.loop).src)).blob()).size), size, `${what}: the music has its own size`);
    }
    await sleep(3000); // longer than the rest before a piece is asked for again
    assert.equal(a.filter((x) => x.file === MUSIC).length, n, `${what}: the music is not asked for again`);
    await r.close();
  }
  ok("a 404, a file of exactly eight pieces and a whole file in mid-download each end, and the sea plays");

  // A fast line: the host itself.
  const f = await context();
  const fast = await open(f, `http://127.0.0.1:${port}`);
  await fast.page.getByTestId("title-card").waitFor({ timeout: 60_000 });
  // Read in the same task as the press, after the game's own listener: the music has its address and is asked to play.
  await fast.page.evaluate(() => addEventListener("pointerup", () => { const a = window.__audios.find((x) => x.loop); window.__atTap = a && { src: a.src, paused: a.paused }; }, { once: true }));
  await fast.page.touchscreen.tap(8, 8);
  const atTap = await fast.page.evaluate(() => window.__atTap);
  assert.ok(atTap?.src.endsWith(`/audio/${MUSIC}`) && !atTap.paused, `the tap itself starts the music from its own address (${JSON.stringify(atTap)})`);
  await plays(fast.page, 10_000, "on a fast line");
  await seaPlays(fast.page, 10_000, "on a fast line");
  const heard = await levels(fast.page);
  assert.ok(heard.startsAt === 0.12 && heard.set.every((x) => x[1] === 0.12), `music that starts at the tap has its full level at once (${JSON.stringify(heard)})`);
  assert.ok((await seaStart(fast.page)) > 0.1, "so has the sea");
  assert.deepEqual(loading, await says(fast.page), "while music loads, the sound button says what it says when music plays");
  assert.ok(loading.pressed === "true" && !loading.claims && !loading.media && loading.state === "none", `nothing says that music is playing (${JSON.stringify({ ...loading, icon: undefined })})`);
  ok("while the music loads the sound button looks as it always does, and nothing says that music is playing");
  assert.deepEqual(fast.asked.filter((r) => r.file === SEA).map((r) => r.range), [undefined], "the sea comes in one download");
  ok("on a fast line the tap itself starts the music from its own address, at its full level, and the sea comes in one download");
} catch (e) {
  console.log("FAIL", e.message);
  code = 1;
} finally {
  for (const f of friends) f.close();
  await browser?.close();
  for (const l of links) l.close();
}
if (!code) console.log("quiet-music-prove ok");
process.exit(code);
