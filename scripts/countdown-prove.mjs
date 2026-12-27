// The turn timer countdown in the HUD (#345): three headless tabs on a host with TURN_MS=25000. Once the roll-off is
// done and nobody acts, every tab shows the chip for the seat the host waits on (the owner reads "You"), and each tab
// hears one polite line. A second state push inside the window (a seat drops and rejoins) must not remount the chip
// or repeat the line. The count runs down, the host moves on (#344) and the chip re-arms; when the turn passes the
// chip names the next seat. One tab asks for reduced motion and gets no entry fade. Every wait is DOM-based.
// #661: the seat the host waits on hears a tick as the count reaches 5, 4, 3, 2 and 1 and a knock at 0, and nobody else does;
// a turn it ends with 8 s left plays nothing, and a muted tab plays nothing.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8099;
const TURN = 25000;
const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
process.on("exit", () => rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", TURN_MS: String(TURN), ACT_RATE: "1000", ACT_CAP: "1000", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results` },
});
process.on("exit", () => host.kill());
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const hostPort = await new Promise((resolve, reject) => {
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  });
  host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
});

// Other proofs may hold the port for a while; wait for it rather than fail or take theirs.
async function serve() {
  for (let i = 0; ; i++) {
    const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
    try {
      await vite.listen();
      return vite;
    } catch (e) {
      await vite.close();
      if (!/EADDRINUSE|already in use/.test(String(e)) || i >= 60) throw e;
      if (i === 0) console.log(`port ${PORT} is busy; waiting`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}
const vite = await serve();
const browser = await chromium.launch({ paintBoard: false });

const errors = [];
let code = 0;

async function tab(name, opts = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 500 }, ...opts });
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
  page.on("response", (r) => r.status() >= 400 && errors.push(`${name}: ${r.status()} ${r.url()}`));
  await page.addInitScript((n) => localStorage.setItem("emberisle-name", n), name);
  // #661: record every clip the page plays instead of playing it. The table clicks below are the gesture that unlocks sound.
  await page.addInitScript(() => {
    window.__plays = [];
    HTMLMediaElement.prototype.play = function () {
      // #814: the background music is music-prove's, not a table sound.
      if (this.src.endsWith("/old_tower_inn_loop.mp3")) return Promise.resolve();
      window.__plays.push({ file: new URL(this.src).pathname.replace("/audio/", ""), volume: this.volume, t: performance.now() });
      return Promise.resolve();
    };
  });
  // #1664: `window.__holdNext = ms` makes the next state, and every message after it for `ms`, reach the page that late, in order.
  await page.addInitScript(() => {
    const d = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
    const queue = [];
    let free = 0;
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      configurable: true,
      get() { return d.get.call(this); },
      set(fn) {
        d.set.call(this, (ev) => {
          if (window.__holdNext && /^\{"type":"state"/.test(ev.data)) free = Date.now() + window.__holdNext, window.__holdNext = 0;
          if (Date.now() >= free) return fn.call(this, ev);
          if (queue.push(() => fn.call(this, ev)) === 1) setTimeout(() => queue.splice(0).forEach((f) => f()), free - Date.now());
        });
      },
    });
  });
  await page.goto(`http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`);
  return { name, page };
}

const view = (t) =>
  t.page.evaluate(() => {
    const s = window.__emberisle.getState();
    const g = s.state;
    if (!g) return null;
    const chip = document.querySelector('[data-testid="turn-countdown"]');
    return {
      you: s.localId,
      legal: s.legal,
      seq: g.seq,
      phase: g.phase,
      current: g.current,
      error: s.error,
      players: g.players.map((p) => ({ id: p.id, name: p.name })),
      chip: chip && { player: chip.dataset.player, seconds: Number(chip.dataset.seconds), text: chip.textContent, fade: getComputedStyle(chip).animationDuration },
      live: document.querySelector('[data-testid="turn-countdown-live"]')?.textContent ?? null,
      liveTexts: window.__liveTexts ?? [],
      states: window.__states ?? 0,
      liveChanges: window.__liveChanges ?? 0,
    };
  });
const views = (tabs) => Promise.all(tabs.map(view));

// #1664: the chip at four of its changes, each beside the host's time left then. The host's clock and the page's are the
// machine's one clock; a page whose Date.now was stepped keeps the real one as window.__realNow.
const chipReadings = (page) =>
  page.evaluate(() => new Promise((resolve) => {
    const got = [];
    const read = (force) => {
      const chip = document.querySelector('[data-testid="turn-countdown"]');
      const timer = window.__emberisle.getState().turnTimer;
      if (!force && (!chip || !timer || got.at(-1)?.secs === Number(chip.dataset.seconds))) return;
      got.push({ player: chip?.dataset.player, secs: Number(chip?.dataset.seconds), host: timer && Math.ceil((timer.deadline - (window.__realNow ?? Date.now)()) / 1000) });
      if (got.length === 4 || force) resolve(got);
    };
    // A chip stuck for 8 s is read as it stands, which fails the four-readings check.
    setTimeout(() => read(true), 8000);
    new MutationObserver(() => read()).observe(document.body, { attributes: true, attributeFilter: ["data-seconds"], childList: true, subtree: true });
  }));
// #1664: steps the page's Date.now 30 s further forward; the real clock stays as window.__realNow.
const stepClock = (t) =>
  t.page.evaluate(() => {
    const real = (window.__realNow ??= Date.now);
    const ahead = (window.__ahead = (window.__ahead ?? 0) + 30_000);
    Date.now = () => real() + ahead;
  });
// Four readings, of which at most one (a render a busy page committed late) is more than a second off the host, for `pid`.
const chipMatches = (readings, pid) => readings.length === 4 && readings.filter((r) => r.player !== pid || Math.abs(r.secs - r.host) > 1).length <= 1;

async function until(check, what, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await check();
    if (got) return got;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out: ${what}`);
}

// Fresh islands can block on their cold render for a while, so the start and the roll-off get a longer wait.
const synced = (tabs, seq, what) =>
  until(async () => {
    const vs = await views(tabs);
    return vs.every((v) => v && v.seq > seq) && new Set(vs.map((v) => v.seq)).size === 1 ? vs : null;
  }, what, 30_000);

const act = (t, fn, arg) => t.page.evaluate(([f, a]) => window.__emberisle.getState()[f](...[].concat(a)), [fn, arg]);

// Every tab's chip names `pid` and reads "You: m:ss" on that seat's own tab, "<name>: m:ss" elsewhere.
async function chipsName(tabs, pid, what) {
  const vs = await until(async () => {
    const vs = await views(tabs);
    return vs.every((v) => v?.chip?.player === pid) ? vs : null;
  }, `${what}: chip for ${pid} on every tab`);
  const name = vs[0].players.find((p) => p.id === pid).name;
  for (const v of vs) {
    const want = new RegExp(`^${v.you === pid ? "You" : name}: \\d+:\\d\\d$`);
    if (!want.test(v.chip.text)) throw new Error(`${what}: chip reads "${v.chip.text}", wanted ${want}`);
  }
  return vs;
}

// Every tab's live region has carried the one line for `pid` (recorded in the page, since a lagging tab may show
// it later than the others and the line is cleared when the window re-arms).
const liveSays = (tabs, pid, what, ms) =>
  until(async () => {
    const vs = await views(tabs);
    const name = vs[0]?.players.find((p) => p.id === pid)?.name;
    return vs.every((v) => v && v.liveTexts.some((t) => new RegExp(`^\\d+ seconds left for ${v.you === pid ? "you" : name}$`).test(t))) ? vs : null;
  }, `${what}: live line for ${pid} on every tab`, ms);

try {
  const a = await tab("Ember");
  // Ember keeps motion for the fade check; the other two ask for reduced motion, which also keeps their island
  // loops idle so three software-GL tabs do not starve each other of frames.
  const b = await tab("Tide", { reducedMotion: "reduce" });
  const c = await tab("Pine", { reducedMotion: "reduce" });
  const tabs = [a, b, c];

  await a.page.getByRole("button", { name: "Host a table" }).click();
  const tableCode = (await a.page.getByTestId("table-code").textContent()).trim();
  for (const t of [b, c]) {
    await t.page.getByPlaceholder(/code/i).fill(tableCode);
    await t.page.getByRole("button", { name: "Join" }).click();
    await t.page.getByTestId("table-code").waitFor();
  }
  for (const t of tabs) {
    await until(async () => (await t.page.locator("li", { hasText: "Pine" }).count()) === 1, `${t.name} sees 3 seats`);
    await t.page.getByRole("button", { name: "Ready", exact: true }).click();
  }
  await a.page.getByRole("button", { name: "Start" }).click();
  let vs = await synced(tabs, -1, "start");

  // The tabs roll the roll-off themselves (#232) so the timer's first idle window is a setup placement.
  for (let n = 0; vs[0].phase === "rollOff"; n++) {
    if (n > 30) throw new Error("roll-off never ended");
    const i = vs.findIndex((v) => v.you === vs[0].current);
    await act(tabs[i], "dispatch", [{ type: "roll" }]);
    vs = await synced(tabs, vs[0].seq, `roll-off roll ${n}`);
  }
  if (vs[0].phase !== "setupSettle") throw new Error(`after the roll-off: ${vs[0].phase}`);
  const first = vs[0].current;
  const firstTab = tabs[vs.findIndex((v) => v.you === first)];
  const seq0 = vs[0].seq;
  console.log(`table ${tableCode}: setup starts, ${first} (${firstTab.name}) is current and nobody acts`);

  // The chip names the waited-on seat on all three tabs. One seat the host is not waiting on will drop and rejoin;
  // the other two tabs watch for extra state pushes, for the chip node being replaced, and for every change to the
  // live region, which must be written exactly once in this window.
  vs = await chipsName(tabs, first, "first window");
  for (const t of tabs) {
    await t.page.evaluate(() => {
      window.__liveTexts = [];
      new MutationObserver(() => {
        const text = document.querySelector('[data-testid="turn-countdown-live"]')?.textContent;
        if (text && text !== window.__liveTexts.at(-1)) window.__liveTexts.push(text);
      }).observe(document.body, { childList: true, characterData: true, subtree: true });
    });
  }
  const dropper = [c, b].find((t) => t !== firstTab);
  const watchers = tabs.filter((t) => t !== dropper);
  for (const t of watchers) {
    await t.page.evaluate(() => {
      window.__states = 0;
      window.__emberisle.subscribe((s, prev) => s.legal !== prev.legal && window.__states++);
      window.__chip = document.querySelector('[data-testid="turn-countdown"]');
      window.__chipGone = 0;
      window.__liveChanges = 0;
      const chip = (n) => n.nodeType === 1 && n.dataset?.testid === "turn-countdown";
      new MutationObserver((muts) => muts.forEach((m) => m.removedNodes.forEach((n) => chip(n) && window.__chipGone++))).observe(document.body, { childList: true, subtree: true });
      new MutationObserver(() => window.__liveChanges++).observe(document.querySelector('[data-testid="turn-countdown-live"]'), { childList: true, characterData: true, subtree: true });
    });
  }
  console.log(`chip on every tab: ${vs.map((v) => `"${v.chip.text}"`).join(", ")}`);

  // Reduced motion: Pine's chip has no entry fade (the global 1 ms rule), Ember's keeps the 200 ms one.
  if (vs[2].chip.fade !== "0s") throw new Error(`reduced-motion tab fades for ${vs[2].chip.fade}`);
  if (vs[0].chip.fade !== "0.2s") throw new Error(`motion tab fades for ${vs[0].chip.fade}`);
  console.log(`entry fade: ${vs[0].chip.fade} on Ember, ${vs[2].chip.fade} on Pine (prefers-reduced-motion)`);

  // A second state push inside the same window: the dropper closes its socket and rejoins, and the host pushes state
  // to every seat. On the watchers the chip element is the same one (same window, whatever the skew wobble).
  const di = tabs.indexOf(dropper);
  await dropper.page.evaluate(() => window.__emberisle.getState().net.drop());
  const w = (vs) => tabs.map((t, i) => vs[i]).filter((_, i) => i !== di);
  vs = await until(async () => {
    const vs = await views(tabs);
    return vs.every((v) => v) && w(vs).every((v) => v.states >= 1) && !vs[di].error && vs[di].chip?.player === first ? vs : null;
  }, `${dropper.name} rejoins and every seat gets a second state`, TURN);
  if (!(w(vs)[0].chip?.seconds > 0 && vs.every((v) => v.seq === seq0))) throw new Error(`the rejoin landed after the window ended (seq ${vs.map((v) => v.seq)}, chip ${w(vs)[0].chip?.text})`);
  const mounted = await Promise.all(watchers.map((t) => t.page.evaluate(() => [window.__chip.isConnected, window.__chipGone])));
  for (const [i, t] of watchers.entries()) {
    if (!mounted[i][0] || mounted[i][1]) throw new Error(`${t.name}'s chip was replaced on the second state push (${mounted[i][1]} removed)`);
    if (w(vs)[i].chip?.player !== first) throw new Error(`${t.name}'s chip lost the seat after the second push`);
  }
  console.log(`${dropper.name} dropped and rejoined with ${w(vs)[0].chip.text} left: ${w(vs).map((v) => v.states).join("/")} extra state(s) on ${watchers.map((t) => t.name).join("/")}, chip still mounted`);

  // At ten seconds each tab hears one polite line. The count runs down, then the host moves on: a new seq, setupRoad,
  // a fresh window for the same seat, and the live region on Ember and Tide was written exactly once in the old one.
  vs = await liveSays(tabs, first, "first window", TURN);
  console.log(`live line on every tab: ${vs.map((v) => `"${v.liveTexts.join(" | ")}"`).join(", ")}`);
  // #775: a state resend to the waited-on seat inside the last 5 s must not add a tick or lose the knock. The dropper rejoins once
  // more with 4 s or less to go, so the host pushes state to the owner again; the exact cue list checked below still has to hold.
  await until(async () => {
    const v = await view(firstTab);
    return v?.chip?.player === first && v.chip.seconds <= 4 && v.chip.seconds >= 2 ? v : null;
  }, `${firstTab.name}'s window is in its last 4 s`, TURN);
  await dropper.page.evaluate(() => window.__emberisle.getState().net.drop());
  const startSecs = vs[0].chip.seconds;
  const low = await until(async () => {
    const v = await view(a);
    return v?.chip?.player === first && v.chip.seconds < startSecs ? v : null;
  }, "countdown counts down", TURN + 5000);
  vs = await until(async () => {
    const vs = await views(tabs);
    return vs.every((v) => v && v.seq > seq0 && v.phase === "setupRoad" && v.chip?.player === first && v.chip.seconds > low.chip.seconds) ? vs : null;
  }, "the host moves on and the chip re-arms", TURN + 5000);
  for (const [i, t] of watchers.entries()) {
    // One write of the line, and the clear when the window re-arms: never a third.
    const n = w(vs)[i].liveChanges;
    if (n < 1 || n > 2) throw new Error(`${t.name}'s live region changed ${n} times across the window`);
  }
  console.log(`countdown ran ${startSecs}s → ${low.chip.seconds}s; host placed for ${first}: seq ${seq0} → ${vs[0].seq}, phase ${vs[0].phase}, chip back at ${vs[0].chip.text}; live region writes: ${w(vs).map((v) => v.liveChanges).join("/")}`);

  // #661: that whole window ran out on the first seat, so its own tab heard the last 5 s: a tick as the count reached each of
  // 5, 4, 3, 2 and 1 (volume 0.5), then the knock at 0 (0.8), a second apart. The other two tabs heard none of it.
  const timerPlays = (t) => t.page.evaluate(() => window.__plays.filter((p) => /^timer_/.test(p.file)));
  // The chip can re-arm a moment before the knock plays, so give the knock up to 5 s to arrive (#775). The checks below still judge the exact list.
  await firstTab.page.waitForFunction(() => window.__plays.some((p) => p.file === "timer_final.wav"), null, { timeout: 5000 }).catch(() => {});
  const owner = await timerPlays(firstTab);
  const names = owner.map((p) => p.file.replace(".wav", ""));
  if (names.join() !== "timer_tick,timer_tick,timer_tick,timer_tick,timer_tick,timer_final") throw new Error(`the waited-on seat heard ${names.join(", ")}`);
  if (!owner.slice(0, 5).every((p) => p.volume === 0.5) || owner[5].volume !== 0.8) throw new Error(`cue volumes ${owner.map((p) => p.volume)}`);
  const gaps = owner.slice(1).map((p, i) => p.t - owner[i].t);
  // Judge the spacing by the median gap and the whole span, not by every gap. The cues are timed from the deadline, but the knock
  // falls where the host hands the turn on and every tab re-renders. On a busy runner that render holds the knock for a second
  // or more (measured 2026-10-17 under full CPU load: ticks 1000 ms apart, knock 2.0-2.7 s after the last tick). A late knock is
  // still one knock in the same window; an early or bunched one fails the span.
  const median = [...gaps].sort((x, y) => x - y)[Math.floor(gaps.length / 2)];
  const span = owner[5].t - owner[0].t;
  if (!(median > 700 && median < 1300 && span > 4000 && span < 9000)) throw new Error(`the cues are not a second apart: ${gaps.map(Math.round)} (median ${Math.round(median)}, span ${Math.round(span)})`);
  for (const t of tabs.filter((t) => t !== firstTab)) {
    const heard = await timerPlays(t);
    if (heard.length) throw new Error(`${t.name} is not waited on but heard ${heard.map((p) => p.file)}`);
  }
  console.log(`last 5 s on ${firstTab.name}: ${names.join(", ")} (gaps ${gaps.map(Math.round).join("/")} ms); the other tabs heard nothing`);

  // The first seat lays its own path with 8 s left, well before the last 5: nothing plays. Then the turn passes: the chip
  // names the second seat everywhere. The second seat's tab is muted for its whole window, so it stays silent too.
  const second = vs[0].players[1].id;
  const secondTab = tabs[vs.findIndex((v) => v.you === second)];
  await secondTab.page.evaluate(async () => (await import("/src/lib/sound.ts")).setMuted(true));
  await firstTab.page.evaluate(() => (window.__plays = []));
  await until(async () => {
    const v = await view(firstTab);
    return v?.chip?.player === first && v.chip.seconds <= 8 ? v : null;
  }, "the first seat's window has 8 s left", TURN);
  await act(firstTab, "pickEdge", vs[tabs.indexOf(firstTab)].legal.path[0]);
  vs = await until(async () => {
    const vs = await views(tabs);
    return vs.every((v) => v && v.current === second && v.phase === "setupSettle") ? vs : null;
  }, "the turn passes to the second seat");
  await new Promise((r) => setTimeout(r, 6000));
  const early = await timerPlays(firstTab);
  if (early.length) throw new Error(`ending the turn with 8 s left still played ${early.map((p) => p.file)}`);
  console.log("ended the turn with 8 s left: nothing played");
  vs = await chipsName(tabs, second, "second seat");
  console.log(`turn passed to ${second}: chips read ${vs.map((v) => `"${v.chip.text}"`).join(", ")}`);

  // #661: the second seat's window runs out with its tab muted. The host moves on, and not one cue played anywhere: the
  // muted tab is the one waited on, and the other tabs never hear it.
  const seq2 = vs[0].seq;
  await until(async () => (await view(a))?.seq > seq2, "the second seat's window runs out", TURN + 10_000);
  for (const t of tabs) {
    const heard = await timerPlays(t);
    if (heard.length) throw new Error(`${t.name} heard ${heard.map((p) => p.file)} in a window that ran out on a muted tab`);
  }
  console.log(`${secondTab.name}'s window ran out on a muted tab: no tab played a cue`);

  // #1664: the waited-on tab reloads mid window on a page too busy to read its rejoin for 3 s. Every message from the welcome
  // on, the first state too, reaches the page 3 s late, in order. The chip must still read the host's time left, not 3 s more.
  vs = await until(async () => {
    const vs = await views(tabs);
    return vs.every((v) => v && v.seq > seq2 && v.chip?.player === v.current) ? vs : null;
  }, "the next window arms", TURN);
  const actor = vs[0].current;
  const actorTab = tabs[vs.findIndex((v) => v.you === actor)];
  await until(async () => (await view(actorTab))?.chip?.seconds <= TURN / 1000 - 4, `${actorTab.name}'s window is 4 s in`, TURN);
  const HOLD = 3000;
  await actorTab.page.addInitScript((hold) => {
    const d = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");
    const queue = [];
    let free = 0;
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      configurable: true,
      get() { return d.get.call(this); },
      set(fn) {
        d.set.call(this, (ev) => {
          if (!free && /^\{"type":"welcome"/.test(ev.data)) free = Date.now() + hold;
          if (Date.now() >= free) return fn.call(this, ev);
          if (queue.push(() => fn.call(this, ev)) === 1) setTimeout(() => queue.splice(0).forEach((f) => f()), free - Date.now());
        });
      },
    });
  }, HOLD);
  await actorTab.page.reload();
  await actorTab.page.waitForFunction(() => window.__emberisle?.getState().screen === "play" && document.querySelector('[data-testid="turn-countdown"]'), null, { timeout: 30_000 });
  // Read at the moment the chip changes, once it names the acting seat and the host deadline is in. A page this busy can still commit a tick's
  // render late, so one reading of the four may show the second before; the 3 s hold would put all four off.
  // The state to wait on: the chip names the acting seat and the page holds the host's deadline (what chipReadings compares to).
  await actorTab.page.waitForFunction(
    (pid) => document.querySelector('[data-testid="turn-countdown"]')?.dataset.player === pid && window.__emberisle?.getState().turnTimer,
    actor,
    { timeout: 10_000 },
  );
  const readings = await chipReadings(actorTab.page);
  if (!chipMatches(readings, actor)) throw new Error(`after a reload whose welcome and first state were read ${HOLD} ms late, ${actorTab.name}'s chip read ${readings.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);
  console.log(`reload with the welcome and first state read ${HOLD} ms late: ${actorTab.name}'s chip read ${readings.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);

  // #1664: a tab's clock steps 30 s forward mid-connection (a clock sync, a wake from sleep with the socket still up). The
  // chip of the next window must count the host's time again, not 30 s less.
  const stepTab = tabs.find((t) => t !== actorTab);
  const { seq: stepSeq, current: stepFrom } = await view(stepTab);
  await stepClock(stepTab);
  const next = await until(async () => {
    const v = await view(stepTab);
    return v?.seq > stepSeq && v.chip?.player === v.current ? v : null;
  }, `the next window on ${stepTab.name} after its clock stepped`, TURN + 10_000);
  const stepped = await chipReadings(stepTab.page);
  if (!chipMatches(stepped, next.current)) throw new Error(`after ${stepTab.name}'s clock stepped 30 s forward, its next window's chip read ${stepped.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);
  console.log(`clock stepped 30 s forward on ${stepTab.name}, the window passing from ${stepFrom} to ${next.current}: the next window's chip read ${stepped.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);

  // #1664: a passed vote moves the deadline of the window shown, for the same seat. The waited-on tab reads that state 3 s
  // late; its clock estimate, which the chip, the cues and the vote's own time all use, must not fall back to that one sample.
  const waited = tabs[(await views(tabs)).findIndex((v) => v.you === next.current)];
  const [asker, voter] = tabs.filter((t) => t !== waited);
  const ext = (t) => t.page.evaluate(() => {
    const s = window.__emberisle.getState();
    return { e: s.net.getTurnExtension(), deadline: s.turnTimer?.deadline, skew: s.clockSkew, seq: s.state.seq };
  });
  const was = await ext(waited);
  await waited.page.evaluate((ms) => (window.__holdNext = ms), HOLD);
  const ask = await until(async () => ((await ext(asker)).e?.key ? ext(asker) : null), `${asker.name} can ask for more time`);
  await asker.page.evaluate(([target, key]) => window.__emberisle.getState().net.requestTurnExtension(target, key), [ask.e.target, ask.e.key]);
  const vote = await until(async () => (await ext(voter)).e?.vote, `${voter.name} sees the vote`);
  await voter.page.evaluate((id) => window.__emberisle.getState().net.answerTurnExtension(id, true), vote.id);
  const extended = await until(async () => {
    const x = await ext(waited);
    return x.deadline >= was.deadline + 50_000 ? x : null;
  }, `${waited.name} gets the extended deadline`, 20_000);
  if (extended.seq !== was.seq || Math.abs(extended.skew - was.skew) > 500) throw new Error(`${waited.name}'s clock estimate went from ${was.skew} to ${extended.skew} ms on the extension's late state`);
  // The chip shows again in the window's last 30 s.
  await until(async () => (await view(waited))?.chip?.player === next.current, `${waited.name}'s chip after the extension`, 70_000);
  const lengthened = await chipReadings(waited.page);
  if (!chipMatches(lengthened, next.current)) throw new Error(`after a passed vote whose state ${waited.name} read ${HOLD} ms late, its chip read ${lengthened.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);
  console.log(`extension read ${HOLD} ms late on ${waited.name}: clock estimate ${was.skew} -> ${extended.skew} ms, chip read ${lengthened.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);

  // #1664: the same seat waited on twice in a row (a setup outpost, then its path) is a new window too. Play the path in hand
  // if there is one, so the next seat places an outpost; that seat's clock steps 30 s forward, then it places it.
  vs = await views(tabs);
  if (vs[0].phase === "setupRoad") {
    const k = vs.findIndex((v) => v.you === vs[0].current);
    await act(tabs[k], "pickEdge", vs[k].legal.path[0]);
    vs = await synced(tabs, vs[0].seq, "the path is placed");
  }
  if (vs[0].phase !== "setupSettle") throw new Error(`wanted an outpost to place, the table is in ${vs[0].phase}`);
  const twice = vs[0].current;
  const twiceTab = tabs[vs.findIndex((v) => v.you === twice)];
  const twiceSeq = vs[0].seq;
  await stepClock(twiceTab);
  await act(twiceTab, "pickVertex", vs[tabs.indexOf(twiceTab)].legal.outpost[0]);
  await until(async () => {
    const v = await view(twiceTab);
    return v?.seq > twiceSeq && v.phase === "setupRoad" && v.current === twice && v.chip?.player === twice ? v : null;
  }, `${twiceTab.name}'s path window after its outpost`);
  const again = await chipReadings(twiceTab.page);
  if (!chipMatches(again, twice)) throw new Error(`after ${twiceTab.name}'s clock stepped 30 s forward, its own next window's chip read ${again.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);
  console.log(`clock stepped 30 s forward on ${twiceTab.name}, waited on twice in a row: its path window's chip read ${again.map((r) => `${r.secs}/${r.host}`).join(", ")} s (chip/host)`);

  // #1664: each welcome measures the skew from its own hello. A second hello going out before the first one's welcome comes
  // (a re-hello on the same socket) must not measure that welcome from the later hello, which reads the chip high by the gap.
  const samples = await a.page.evaluate(async () => {
    const { connectTable } = await import("/src/lib/net/table.ts");
    const hellos = [];
    const got = [];
    let socket;
    class Socket {
      readyState = 1;
      constructor() { socket = this; }
      send(raw) { if (JSON.parse(raw).type === "hello") hellos.push(Date.now()); }
      close() {}
    }
    const client = connectTable("ws://fixture", { clock: (s) => got.push(s) }, Socket);
    socket.onopen?.({});
    // The host answers each hello at once, on this same clock: the true skew is 0.
    const welcome = (i) => socket.onmessage({ data: JSON.stringify({ type: "welcome", code: "ABCD", serverNow: hellos[i] }) });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    client.join("ABCD", { name: "Ember", color: "red", avatarId: null });
    await wait(1500);
    client.rejoin("ABCD", "s");
    welcome(0);
    welcome(1);
    await wait(100);
    client.rejoin("ABCD", "s");
    welcome(2);
    client.close();
    return got;
  });
  if (!samples.length || samples.some((s) => Math.abs(s) > 100)) throw new Error(`overlapping hellos measured the skew as ${samples.join(", ")} ms (true 0)`);
  console.log(`overlapping hellos: the welcomes measured ${samples.join(", ")} ms of skew (true 0)`);

  if (errors.length) throw new Error(`console errors:\n${errors.join("\n")}`);
  console.log("PASS countdown-prove");
} catch (e) {
  console.error("FAIL", e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  host.kill();
  if (host.exitCode === null && host.signalCode === null) await Promise.race([once(host, "exit"), new Promise((r) => setTimeout(r, 3000).unref())]);
  process.exit(code);
}
