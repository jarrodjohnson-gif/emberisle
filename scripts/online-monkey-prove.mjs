// #3092: an online game played the way a restless person plays it, on a phone that loses its connection.
// One real page at a phone size and three bots, through a real host, behind a relay that is slow, drops, or goes silent.
// A seed picks every action: a move by hand (the real buttons and taps on the board), a tap or a double tap on anything on
// screen, chat, turning the phone, going to the background and back, a sheet closed, and what the connection does (a delay of
// 0 to 500 ms each way, a drop, a host restart, a connection that goes silent without closing).
// After every action: no page error; the page shows the newest table that reached it; a sheet closes when Close is tapped.
// Every ten actions, and at the end, the connection is let calm down and:
//   - the page comes back by itself and shows the same table as the host, read by a watcher that goes round the relay;
//   - the bots play on until the person is needed, and then the person's move reaches the host in time.
// A failure prints the seed, the last 20 actions and saves test-results/online-monkey-<seed>.png.
// Run: npm run online-monkey-prove (the CI seeds). By hand: -- --seed 7, -- --seeds 100-129, with --steps 120 for a longer game
// and --verbose to print every action. The same seed gives the same island, dice and choices. Timing still differs a little from
// run to run, so what is on screen when a choice is made can too: run a failing seed a few times.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import WebSocket, { WebSocketServer } from "../server/node_modules/ws/wrapper.mjs";
import { createGame } from "../src/lib/game/board.ts";
import { PROTO, TABLE_CAPS } from "../src/lib/net/proto.ts";
import { chromium } from "./proof-browser.mjs";

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? null : process.argv[i + 1]; };
// Between them: drops, host restarts, a silent connection and most sheets, on an upright and a sideways phone.
const CI_SEEDS = [2, 3, 6];
const [from, to] = (arg("seeds") ?? "").split("-").map(Number);
const SEEDS = arg("seed") ? [Number(arg("seed"))] : from ? Array.from({ length: (to || from) - from + 1 }, (_, i) => from + i) : CI_SEEDS;
const STEPS = Number(arg("steps") ?? 60);
const VERBOSE = process.argv.includes("--verbose");
const CALM_EVERY = 10;
const FROZEN_MS = 5000; // a table that reached the page is on screen by then
const CLOSE_MS = 4000;
const BACK_MS = 25_000; // after a drop or a restart: the page's waits between tries are 1, 2, 4 and 8 s
// Nothing tells the page about a silent connection. It asks the host every 30 s, or up to 60 s after a return from the background
// (the host answers two at once, then one per 30 s), then twice more before it dials again. docs/research/rejoin.md allows 75 s.
const SILENT_MS = 85_000;
const MOVE_MS = 20_000;
const SEED_MS = 120_000 + STEPS * 3000; // a whole seed, so a page or host that hangs still gives its seed and actions
// Never tapped at random: these leave the table, which ends the run.
const LEAVE = /leave|^menu$|back to (the )?title/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Fault extends Error {}
const until = async (fn, ms, what) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Fault(typeof what === "function" ? await what() : what);
    await sleep(60);
  }
};

const root = mkdtempSync(path.join(tmpdir(), "emberisle-monkey-"));
const children = new Set();
process.on("exit", () => { for (const c of children) c.kill("SIGKILL"); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

// The host's dice, seeded: rules.ts draws each die with crypto.getRandomValues.
writeFileSync(path.join(root, "dice.mjs"), `let s = Number(process.env.DICE_SEED);
const real = crypto.getRandomValues.bind(crypto);
crypto.getRandomValues = (buf) => {
  if (!(buf instanceof Uint32Array) || buf.length !== 1) return real(buf);
  s = (s + 0x6d2b79f5) | 0;
  let t = Math.imul(s ^ (s >>> 15), 1 | s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  buf[0] = (t ^ (t >>> 14)) >>> 0;
  return buf;
};
`);

// A number from 0 to 1 for one choice. It hangs on the seed, the step and the choice's name only, so one choice that goes
// another way (a button that came a moment later) does not move all the ones after it.
const chance = (seed, step, name) => {
  let h = 2166136261;
  for (const c of `${seed}/${step}/${name}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

async function startHost(world) {
  const host = spawn(process.execPath, ["--import", path.join(root, "dice.mjs"), "--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: {
      ...process.env, PORT: String(world.hostPort ?? 0), DICE_SEED: String(world.seed * 1000 + world.boots++),
      ROOMS_DIR: world.dir, PROFILES_DIR: path.join(world.dir, "profiles"), RESULTS_DIR: path.join(world.dir, "results"),
      // No clock moves for the person here, so a move that never arrives shows as one.
      TURN_MS: "3600000", GRACE_MS: "3600000", HOLD_MS: "3600000", BOT_ANSWER_MS: "200", OPEN_CAP: "1000", OPEN_IP_CAP: "1000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(host);
  host.stderr.on("data", (d) => (world.hostErr += d));
  host.once("exit", () => children.delete(host));
  world.host = host;
  world.hostPort = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`host did not start: ${world.hostErr}`)), 15_000);
    host.once("exit", (c) => reject(Error(`host ended with ${c}: ${world.hostErr}`)));
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) { clearTimeout(timer); resolve(Number(m[1])); } });
  });
}
const hostGone = (world) => world.host.exitCode !== null || world.host.signalCode !== null;
async function stopHost(world) {
  if (hostGone(world)) return;
  const gone = once(world.host, "exit");
  world.host.kill("SIGTERM");
  await gone;
}

// The connection between the page and the host.
async function startRelay(world) {
  const net = { delay: 0, down: false, pairs: new Set(), last: null };
  const relay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(relay, "listening");
  relay.on("connection", (page) => {
    page.on("error", () => {});
    if (net.down) return page.terminate();
    // autoPong off: on a silent connection the host's own pings must go unanswered too.
    const pair = { page, host: new WebSocket(`ws://127.0.0.1:${world.hostPort}`, { autoPong: false }), silent: false, dead: false };
    net.pairs.add(pair);
    pair.host.on("error", () => {});
    const open = once(pair.host, "open").catch(() => {});
    pair.host.on("ping", (d) => pair.silent || pair.host.pong(d));
    // Each way keeps its order, however the delay changes.
    const way = () => {
      let line = Promise.resolve();
      return (go) => {
        const due = Date.now() + net.delay;
        line = line.then(async () => {
          await open;
          const wait = due - Date.now();
          if (wait > 0) await sleep(wait);
          if (!pair.dead && !pair.silent) go();
        });
      };
    };
    const up = way();
    const down = way();
    page.on("message", (raw) => up(() => pair.host.readyState === 1 && pair.host.send(String(raw))));
    pair.host.on("message", (raw) => down(() => {
      if (page.readyState !== 1) return;
      const text = String(raw);
      page.send(text);
      if (text.startsWith('{"type":"state"')) net.last = { at: Date.now(), game: JSON.parse(text).game };
    }));
    const end = () => { if (pair.dead) return; pair.dead = true; net.pairs.delete(pair); page.terminate(); pair.host.terminate(); };
    // A silent connection says nothing when the host lets it go either.
    page.on("close", end);
    pair.host.on("close", () => pair.silent || end());
    pair.end = end;
  });
  net.cut = () => { for (const p of [...net.pairs]) p.end(); };
  net.silence = () => { for (const p of net.pairs) p.silent = true; };
  net.port = relay.address().port;
  net.close = () => { net.cut(); relay.close(); };
  return net;
}

// What the host has, from a watcher's connection of its own that does not go through the relay.
function startWatcher(world) {
  const eye = { game: null, at: 0, stopped: false };
  const dial = () => {
    if (eye.stopped) return;
    const ws = (eye.ws = new WebSocket(`ws://127.0.0.1:${world.hostPort}`));
    ws.on("open", () => ws.send(JSON.stringify({ type: "hello", proto: PROTO, caps: TABLE_CAPS, code: world.code, watch: true })));
    ws.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.type === "state") { eye.game = m.game; eye.at = Date.now(); } });
    ws.on("error", () => {});
    ws.on("close", () => setTimeout(dial, 150));
  };
  dial();
  eye.stop = () => { eye.stopped = true; eye.ws.terminate(); };
  return eye;
}

// The part of a table that everyone at it sees the same.
const shared = (g) => g && JSON.stringify([g.seq, g.phase, g.current, g.turn, g.dice, g.robberHex, g.players.map((p) => [p.id, p.kind, p.pathsLeft]), g.vertices.filter((v) => v.building).map((v) => [v.id, v.building.playerId, v.building.kind]), g.edges.filter((e) => e.path).map((e) => [e.id, e.path])]);

async function play(seed) {
  const code = "MNKY";
  const world = { seed, code, dir: mkdtempSync(path.join(root, `${seed}-`)), boots: 0, hostErr: "", hostPort: null };
  const game = createGame({ humans: [{ name: "Ember" }], bots: 3, seed });
  const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `${code}-${p.id}`, ...(p.kind === "bot" ? { bot: true } : {}) }));
  const me = game.players.find((p) => p.kind !== "bot").id;
  writeFileSync(path.join(world.dir, `${code}.json`), JSON.stringify({ code, host: seats.find((s) => s.pid === me).id, next: 4, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now() }));
  await startHost(world);
  const net = await startRelay(world);
  const eye = startWatcher(world);

  const upright = chance(seed, 0, "upright") < 0.6;
  const size = upright ? { width: 390, height: 844 } : { width: 844, height: 390 };
  const context = await browser.newContext({ viewport: size, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && !/^WebSocket connection to '/.test(m.text()) && pageErrors.push(m.text()));
  await page.addInitScript(([code, secret]) => {
    if (!sessionStorage.getItem("seated")) {
      sessionStorage.setItem("seated", "1");
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
      localStorage.setItem("emberisle-seat-live", code);
      localStorage.setItem("emberisle-water", "simple");
    }
    window.open = () => null; // Report a bug
    window.__hidden = false;
    Object.defineProperty(document, "hidden", { get: () => window.__hidden });
    Object.defineProperty(document, "visibilityState", { get: () => (window.__hidden ? "hidden" : "visible") });
    // Nothing here looks at the island, so it is not painted. Taps on it still land.
    for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
  }, [code, `${code}-${me}`]);

  const done = [];
  const t0 = Date.now();
  const note = (what) => {
    done.push(`${String(done.length + 1).padStart(3)}  ${((Date.now() - t0) / 1000).toFixed(1).padStart(5)} s  ${what}`);
    if (VERBOSE) console.log(done.at(-1));
  };
  const read = () => page.evaluate(() => {
    const s = window.__emberisle.getState();
    return {
      screen: s.screen, game: s.state, status: s.connectionHealth.status, legal: s.legal, error: s.error,
      offer: s.offer && { from: s.offer.from, id: s.offer.tradeId }, steal: !!s.pendingSteal, pending: s.pendingPlace,
    };
  });
  const tap = async (at, twice) => {
    await page.touchscreen.tap(at.x, at.y);
    if (twice) await page.touchscreen.tap(at.x, at.y);
  };
  // Where a button could be tapped now: on screen, on, and with nothing over its middle.
  const spots = (css) => page.evaluate((css) => [...document.querySelectorAll(css)].flatMap((el) => {
    if (el.disabled || el.getAttribute("aria-disabled") === "true") return [];
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (r.width < 2 || r.height < 2 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return [];
    const top = document.elementFromPoint(x, y);
    if (!top || !(el === top || el.contains(top))) return [];
    return [{ x, y, name: (el.getAttribute("aria-label") || el.innerText || el.dataset.testid || el.tagName).replace(/\s+/g, " ").trim().slice(0, 60) }];
  }), css);
  const press = async (css, name, twice) => {
    const at = (await spots(css)).find((s) => !name || name.test(s.name));
    if (at) await tap(at, twice);
    return !!at;
  };

  const errorsNow = () => { if (pageErrors.length) throw new Fault(`page error: ${pageErrors.join(" | ").slice(0, 600)}`); };
  // The newest table that reached the page is the one it shows.
  const notFrozen = () => until(async () => {
    const last = net.last;
    if (!last) return true;
    const g = (await read()).game;
    return shared(g) === shared(net.last.game);
  }, FROZEN_MS, async () => { const s = await read(); return `the board is frozen: the page shows step ${s.game?.seq} (${s.game?.phase}) while step ${net.last.game.seq} (${net.last.game.phase}) reached it, on screen "${s.screen}", ${s.status}`; });

  // Everything that lies over the board until the person closes it. The win screen isn't one: Play again ends it.
  const SHEETS = '[role="dialog"]:not([data-testid="win-screen"]), [role="alertdialog"], [id^="player-menu-"], [data-testid="chat-backdrop"]';
  const sheets = () => page.evaluate((css) => [...document.querySelectorAll(css)].filter((d) => d.getBoundingClientRect().width > 0)
    .map((d) => [d.dataset.testid || d.id, d.getAttribute("aria-label")].filter(Boolean).join(" ") || "a sheet"), SHEETS);
  // Closes them with taps on their own Close, Back or Stay. The table menu has none: its button closes it. Every tap must close one.
  const closeSheets = async () => {
    for (;;) {
      const open = await sheets();
      if (!open.length) return;
      const before = open.join(", ");
      await until(async () => {
        const shut = `:is(${SHEETS}) button, [aria-label="Close chat"]`;
        const done = (await press(shut, /^(close|close chat|back|stay)$/i)) || (await press('[aria-label="Table menu"][aria-expanded="true"]'));
        // Close can be scrolled out of a tall sheet (#3160): a person scrolls up to it.
        if (!done) await page.evaluate((css) => document.querySelectorAll(css).forEach((d) => (d.scrollTop = 0)), SHEETS);
        await sleep(200);
        return (await sheets()).join(", ") !== before;
      }, CLOSE_MS, `this does not close: ${before}`);
    }
  };

  // One real step of the person's own move: the button or the spot on the board that is next. Null when nobody waits for them.
  const move = async (step, twice) => {
    const s = await read();
    const g = s.game;
    if (!g || s.screen !== "play") return "nothing to do yet";
    const mine = g.current === me;
    const owes = g.discardNeeded?.[me] ?? 0;
    if (g.phase === "over") return (await press("button", /^play again$/i, twice)) ? "Play again" : null;
    if (s.offer && s.offer.from !== me && (await press('[data-testid="trade-toast"] button', /^(no|dismiss|take back)$/i, twice))) return "answer an offer";
    if (g.phase === "discard") {
      if (!owes) return null;
      const goods = await spots('[data-testid="discard-pick"] .discard-good button, [data-testid="discard-pick"] button.discard-good');
      if (await press("button", /^discard \d+$/i, twice)) return "send the discard";
      const pick = goods.filter((b) => /^discard .* kept$/i.test(b.name) && !/ 0 kept$/i.test(b.name));
      if (!pick.length) return "no good to discard yet";
      const at = pick[Math.floor(chance(seed, step, "good") * pick.length)];
      await tap(at);
      return `pick a good (${at.name})`;
    }
    if (!mine) return null;
    if (g.phase === "roll" || g.phase === "rollOff") return (await press("button", /^roll$/i, twice)) ? "Roll" : "no Roll yet";
    if (s.steal) {
      const seats = await spots(".take-row button");
      if (!seats.length) return "no seat to take from yet";
      await tap(seats[Math.floor(chance(seed, step, "victim") * seats.length)], twice);
      return "take from a seat";
    }
    if (s.pending) return (await press('[data-testid="place-chip"]', null, twice)) ? "Place" : "no Place yet";
    const target = await page.evaluate((pick) => {
      const hi = window.__emberisle.getState().highlights();
      const ids = [...hi.vertices, ...hi.edges, ...hi.hexes];
      const first = Math.floor(pick * ids.length);
      for (let i = 0; i < ids.length; i++) {
        const id = ids[(first + i) % ids.length];
        const at = window.__isle?.screenOf(id);
        if (at && document.elementFromPoint(at.x, at.y)?.tagName === "CANVAS") return { id, ...at };
      }
      return ids.length ? { id: null } : null;
    }, chance(seed, step, "spot"));
    if (target?.id) { await tap(target); return `tap ${target.id} on the board`; }
    if (target) return "every lit spot is covered";
    if (g.phase === "main") return (await press("button", /^end turn$/i, twice)) ? "End turn" : (await press("button", /^cancel$/i)) ? "Cancel" : "no End turn yet";
    return `nothing lit in ${g.phase}`;
  };

  let silent = false;
  // The connection calms down. The page must come back by itself, agree with the host, and be able to play.
  const calm = async (step) => {
    net.delay = 0;
    net.down = false;
    note("the connection calms down");
    const same = async () => { const s = await read(); return s.status === "Reachable" && s.screen === "play" && shared(s.game) === shared(eye.game); };
    await until(same, silent ? SILENT_MS : BACK_MS, async () => { const s = await read(); return `the page and the host do not agree: page "${s.screen}" ${s.status} step ${s.game?.seq} ${s.game?.phase} ${s.game?.current}, host step ${eye.game?.seq} ${eye.game?.phase} ${eye.game?.current}${s.error ? `, "${s.error}"` : ""}`; });
    // The person's own hand is the one the host sent last.
    const hand = (g) => JSON.stringify(g?.players.find((p) => p.id === me));
    const s = await read();
    if (shared(s.game) === shared(net.last?.game) && hand(s.game) !== hand(net.last.game)) throw new Fault(`the page's own hand is not the host's: ${hand(s.game)} and ${hand(net.last.game)}`);
    await closeSheets();
    // Someone can always move. The bots play by themselves; the person has the real buttons.
    const start = shared(eye.game);
    let tries = 0;
    let said = "";
    await until(async () => {
      if (shared(eye.game) !== start) return true;
      await closeSheets();
      const what = await move(step + tries++ / 100, false);
      if (what) said = what;
      await sleep(150);
      return shared(eye.game) !== start;
    }, silent ? SILENT_MS : MOVE_MS, async () => { const s = await read(); return `nobody can move: step ${eye.game.seq}, ${eye.game.phase}, ${eye.game.current === me ? "the person's" : `${eye.game.current}'s`} turn, last try "${said}"${s.error ? `, "${s.error}"` : ""}`; });
    await until(same, silent ? SILENT_MS : FROZEN_MS, async () => { const s = await read(); return `after a move the page and the host do not agree: page step ${s.game?.seq} ${s.game?.phase}, host step ${eye.game?.seq} ${eye.game?.phase}`; });
    silent = false;
  };

  const act = async (step) => {
    const r = (name) => chance(seed, step, name);
    const kind = r("kind");
    const twice = r("twice") < 0.3;
    if (kind < 0.4) return note(`move: ${(await move(step, twice)) ?? "not the person's turn"}${twice ? " (double tap)" : ""}`);
    if (kind < 0.66) {
      const all = (await spots('button, [role="button"], [role="tab"], [role="radio"], [role="switch"], summary')).filter((b) => !LEAVE.test(b.name));
      if (!all.length) return note("nothing to tap");
      const at = all[Math.floor(r("button") * all.length)];
      note(`tap "${at.name}"${twice ? " twice" : ""}`);
      return tap(at, twice);
    }
    if (kind < 0.71) {
      const view = page.viewportSize();
      const at = { x: Math.floor(r("x") * view.width), y: Math.floor(r("y") * view.height) };
      const on = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button, a")?.textContent ?? "", at);
      if (LEAVE.test(on)) return note("a tap on Leave, left out");
      note(`tap at ${at.x}, ${at.y}`);
      return tap(at, twice);
    }
    if (kind < 0.76) {
      const box = page.locator("#chat-input");
      if (!(await box.isVisible())) { note("open the chat"); return press("button", /chat/i); }
      note("chat");
      // The field can go as the chat folds away under it.
      await box.fill(`hello ${step}`, { timeout: 1000 }).catch(() => {});
      return page.keyboard.press("Enter");
    }
    if (kind < 0.8) {
      const { width, height } = page.viewportSize();
      note("turn the phone");
      return page.setViewportSize({ width: height, height: width });
    }
    if (kind < 0.85) {
      const ms = 200 + Math.floor(r("away") * 1500);
      note(`to the background for ${ms} ms`);
      const show = (hidden) => page.evaluate((hidden) => { window.__hidden = hidden; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); }, hidden);
      await show(true);
      await sleep(ms);
      return show(false);
    }
    if (kind < 0.89) { const open = await sheets(); note(open.length ? `close ${open.join(", ")}` : "no sheet to close"); return closeSheets(); }
    if (kind < 0.94) { net.delay = Math.floor(r("delay") * 501); return note(`the connection takes ${net.delay} ms each way`); }
    if (kind < 0.97) {
      const ms = Math.floor(r("drop") * 2000);
      note(`the connection drops for ${ms} ms`);
      net.down = true;
      net.cut();
      await sleep(ms);
      net.down = false;
      return;
    }
    if (kind < 0.985) {
      note("the host restarts");
      await stopHost(world);
      await sleep(Math.floor(r("off") * 1500));
      return startHost(world);
    }
    note("the connection goes silent");
    silent = true;
    net.silence();
  };

  const run = async () => {
    await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${net.port}`);
    await until(async () => { const s = await page.evaluate(() => window.__emberisle?.getState().screen); return s === "play"; }, 60_000, "the table never opened");
    for (let step = 1; step <= STEPS; step++) {
      await act(step);
      await sleep(Math.floor(chance(seed, step, "pause") * 250));
      // First, as every other check fails too once the host is gone.
      if (hostGone(world)) throw new Fault("the host ended");
      errorsNow();
      await notFrozen();
      if (step % CALM_EVERY === 0 || step === STEPS) await calm(step);
      errorsNow();
    }
  };
  const within = (work, ms, what) => {
    let timer;
    return Promise.race([work, new Promise((_, no) => { timer = setTimeout(() => no(new Fault(what)), ms); })]).finally(() => clearTimeout(timer));
  };
  let fault = null;
  try {
    await within(run(), SEED_MS, `the seed is not done after ${SEED_MS / 1000} s`);
  } catch (e) {
    fault = hostGone(world) ? "the host ended" : e instanceof Fault ? e.message : `the test itself failed: ${e.stack}`;
    // Printed before anything is closed, as closing can hang too.
    console.log(`FAIL seed ${seed}, step ${done.length}: ${fault}\n  the last 20 actions:\n${done.slice(-20).map((l) => `  ${l}`).join("\n")}\n  picture: test-results/online-monkey-${seed}.png\n  again: npm run online-monkey-prove -- --seed ${seed} --steps ${STEPS} --verbose${world.hostErr ? `\n  the host said: ${world.hostErr.slice(-600)}` : ""}`);
    mkdirSync("test-results", { recursive: true });
    await page.screenshot({ path: `test-results/online-monkey-${seed}.png`, timeout: 10_000 }).catch(() => {});
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  const g = eye.game;
  eye.stop();
  net.close();
  await within(Promise.all([context.close(), stopHost(world)]), 15_000, "").catch(() => world.host.kill("SIGKILL"));
  if (!fault) console.log(`ok   seed ${seed}: ${done.length} actions in ${secs} s, to step ${g.seq} of the game (turn ${g.turn}, ${g.phase})`);
  return !fault;
}

const t0 = Date.now();
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, optimizeDeps: { entries: ["index.html", "src/**/*.{ts,tsx}"] }, logLevel: "error" });
await vite.listen();
const port = vite.httpServer.address().port;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const bad = [];
for (const seed of SEEDS) {
  // Only a start that fails gets here: play() prints its own faults.
  const ok = await play(seed).catch((e) => console.log(`FAIL seed ${seed}, before the first action: ${e.stack}`));
  if (!ok) bad.push(seed);
}
console.log(bad.length ? `online-monkey-prove: ${bad.length} of ${SEEDS.length} seeds failed: ${bad.join(", ")}` : `online-monkey-prove ok: ${SEEDS.length} seeds, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(bad.length ? 1 : 0);
