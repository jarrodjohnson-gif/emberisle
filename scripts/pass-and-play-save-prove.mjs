// #3202: a pass and play game survives a reload and a closed tab, and never shows more than was on screen before.
//   1. At the opening, a roll, a main turn, two discards on another seat's turn, a wayfarer move and in a five-seat game: a
//      reload, and Continue game in a new tab, show word for word the screen from before, with the same seat's hand and buttons.
//      From the page's first moment on, no other hand is ever drawn. The game goes on from there, move for move, to its end.
//   2. A bought fortune and a theft are announced once: a reload repeats no notice, no turn call and no sound. End turn and a
//      reload in the same moment show the screen End turn leads to.
//   3. A save that fits no seat's view exactly is dropped, and the title works.
//   4. One save for both kinds of game, the newest. A finished or left game leaves none behind.
// The real host serves the built game. SHOTS=<dir> saves the screens before and after.
// Run: npm run build, then npm run pass-and-play-save-prove
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "./proof-browser.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const STEP_MS = 20_000;
const KEY = "emberisle-practice-save";
const TAB = "emberisle-practice";
const { SHOTS } = process.env;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 900)}`}`);
  if (!ok) failed++;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// One fixed row of random numbers in place of the browser's, from its start at every call. Runs here and in the page.
function steer() {
  let a = 3099;
  crypto.getRandomValues = (buf) => {
    for (let i = 0; i < buf.length; i++) {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      buf[i] = t ^ (t >>> 14);
    }
    return buf;
  };
}
// Every seat is a person's; the bots' rule picks their moves here.
const owing = (g) => g.players.filter((p) => (g.discardNeeded[p.id] ?? 0) > 0).map((p) => p.id);
const mover = (g) => (g.phase === "discard" ? owing(g)[0] : g.current);
const move = (g) => {
  const who = mover(g);
  const action = chooseBotAction(g, who);
  const res = applyAction(g, who, action);
  if (res.error) throw new Error(res.error);
  return { action, who, next: res.state };
};
function find(want, seats = 4) {
  steer();
  for (let seed = 1; seed < 80; seed++) {
    const o = { humans: Array.from({ length: seats }, (_, i) => ({ name: i ? `Seat ${i + 1}` : "Ember" })), bots: 0, seed };
    let g = seats > 4 ? createExpandedGame(o) : createGame(o);
    for (let n = 0; g.phase !== "over" && n < 5000; n++) {
      if (want(g)) return g;
      g = move(g).next;
    }
  }
  throw new Error("no such state");
}
const cards = (p) => Object.values(p.resources).reduce((a, b) => a + b, 0);
const holder = (g) => g.players.find((p) => p.id === mover(g));
// A hand no other seat has, so a wrong hand on the screen can't look right.
const told = (g) => cards(holder(g)) > 0 && g.players.every((p) => p === holder(g) || !same(p.resources, holder(g).resources));
const CASES = {
  "in the opening": find((g) => g.phase === "setupSettle" && g.setupIndex > 5),
  "before a roll": find((g) => g.phase === "roll" && g.current === "p2" && g.turn > 20 && told(g)),
  "in a main turn, holding a fortune": find((g) => g.phase === "main" && g.current === "p1" && g.turn > 20 && told(g) && Object.values(g.players.find((p) => p.id === "p1").hidden).some(Boolean)),
  "at a discard on another seat's turn": find((g) => g.phase === "discard" && owing(g).length > 1 && owing(g)[0] !== g.current && told(g)),
  "at a wayfarer move": find((g) => g.phase === "robber" && g.current === "p3" && g.turn > 12 && told(g)),
  "in a five-seat game": find((g) => g.phase === "main" && g.current === "p4" && g.turn > 12 && told(g), 5),
};
// The second seat's discard, after the first has paid its own.
CASES["at the second discard of one roll"] = move(CASES["at a discard on another seat's turn"]).next;

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(`${DIST}index.html`)) {
  console.log("FAIL no dist/index.html: run npm run build first");
  process.exit(1);
}
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-pass-and-play-save-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", DIST, ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: path.join(rooms, "results") },
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(rooms, { recursive: true, force: true, maxRetries: 5 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const port = await new Promise((resolve, reject) => {
  host.once("exit", (c) => reject(new Error(`host exit ${c}`)));
  host.stdout.on("data", (d) => /listening (\d+)/.test(String(d)) && resolve(/listening (\d+)/.exec(String(d))[1]));
});
const URL_ = `http://127.0.0.1:${port}/`;
const browser = await chromium.launch({ saved: true });

const errors = [];
async function open({ width = 390, height = 844 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await context.addInitScript((draws) => {
    // This proof reads the page, not the island, so the software GL draws nothing.
    if (!draws) for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    window.__titles = 0;
    // Every hand this page has drawn, and every notice, from its first moment.
    window.__hands = new Set();
    window.__notices = [];
    window.__sounds = [];
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      // The loop is the music, and click_001 the press of a button.
      if (!/loop|click_001/.test(this.src)) window.__sounds.push(new URL(this.src).pathname);
      return play.call(this);
    };
    // The words a person can see below `root`, without the +1 or -1 and the lit card that play over a count for a moment.
    window.__words = (root) => {
      const words = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode()); ) {
        const el = n.parentElement;
        if (n.data.trim() && !/^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName) && window.__shown(el) && !el.closest(".goods-lit, .goods-tab")) words.push(n.data.trim());
      }
      return words;
    };
    window.__shown = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !el.closest('[aria-live], [role="alert"], [role="status"], .sr-only');
    // The hand a person can see. Another seat's discard hides it.
    window.__hand = () => {
      const dock = document.querySelector('[data-testid="hand-dock"]');
      return dock?.checkVisibility() ? window.__words(dock).join(" ") : null;
    };
    let last = "";
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="title-card"]')) window.__titles++;
      const hand = window.__hand();
      if (hand) window.__hands.add(hand);
      for (const id of ["turn-moment", "banner", "announce-error"]) {
        const t = document.querySelector(`[data-testid="${id}"]`)?.textContent;
        if (t && `${id}: ${t}` !== last) window.__notices.push((last = `${id}: ${t}`));
      }
    }).observe(document, { childList: true, subtree: true, characterData: true });
  }, !!SHOTS);
  const page = await context.newPage();
  watch(page);
  await page.goto(URL_);
  return page;
}
const watch = (page) => page.on("pageerror", (e) => errors.push(String(e)));
const button = (page, name) => page.getByRole("button", { name, exact: true });
const inPlay = (page) => page.waitForFunction(() => window.__emberisle?.getState().screen === "play" && window.__emberisle.getState().state, null, { timeout: STEP_MS }).then(() => true, () => false);
const stored = (page) => page.evaluate(([k, t]) => ({ save: localStorage.getItem(k), tab: sessionStorage.getItem(t) }), [KEY, TAB]);
const read = (page) =>
  page.evaluate(() => {
    const s = window.__emberisle.getState();
    return { screen: s.screen, mode: s.mode, state: s.state, log: s.gameLog, localId: s.localId, seatCount: s.seatCount ?? null, titles: window.__titles, hands: [...window.__hands], notices: window.__notices, sounds: window.__sounds };
  });
// All a person can read or press: every visible word, and each button with its name and whether it is on. The live regions are a
// screen reader's, and speak only on a change. Read once it has stood still.
async function view(page) {
  const now = () =>
    page.evaluate(() => {
      const buttons = [...document.querySelectorAll("button")].filter(window.__shown).map((b) => `${b.getAttribute("aria-label") ?? b.textContent.trim()}${b.disabled || b.getAttribute("aria-disabled") === "true" ? " (off)" : ""}${b.getAttribute("aria-pressed") === "true" ? " (pressed)" : ""}`);
      return { hand: window.__hand(), words: window.__words(document.body), buttons };
    });
  // The turn call leaves by itself.
  await page.getByTestId("turn-moment").waitFor({ state: "detached", timeout: STEP_MS });
  let was = await now();
  for (let still = 0, n = 0; still < 4 && n < 80; n++) {
    await page.waitForTimeout(150);
    const is = await now();
    still = same(is, was) ? still + 1 : 0;
    was = is;
  }
  return was;
}
const differ = (a, b) => ({ gone: [...a.words, ...a.buttons].filter((w) => ![...b.words, ...b.buttons].includes(w)), new: [...b.words, ...b.buttons].filter((w) => ![...a.words, ...a.buttons].includes(w)), hand: [a.hand, b.hand] });
// Pass and play by its button, then this state on the table.
async function start(page, g, kind = "Pass and play") {
  await button(page, kind).tap();
  await inPlay(page);
  // Written by the module that saves, so it is in.
  await page.waitForFunction((k) => localStorage.getItem(k), KEY, { timeout: STEP_MS }).catch(() => {});
  if (g) await put(page, g);
}
const put = (page, g) => page.evaluate((g) => window.__emberisle.setState({ state: g, gameLog: g.log.map((text, at) => ({ at, text })), seatCount: g.players.length }), g);
async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, "-")}.png` });
}

try {
  // 1. The same screen again.
  const moment = async ([name, g]) => {
    const page = await open();
    await start(page, g);
    const before = await view(page);
    const was = await read(page);
    await shot(page, `${name} before`);
    // Setup has no hand on screen; everywhere else the seat that moves shows its own.
    if (g.phase !== "setupSettle") {
      const goods = { Wood: "timber", Brick: "clay", Sheep: "wool", Wheat: "grain", Stone: "ore" };
      const want = Object.entries(goods).map(([word, good]) => (g.phase === "discard" ? `Discard ${word}: 0 picked, ${holder(g).resources[good]} kept` : `${holder(g).resources[good]} ${word}`));
      const seen = g.phase === "discard" ? before.buttons.map((b) => b.replace(" (off)", "")) : [before.hand ?? ""];
      check(`${name}: the hand on screen is ${holder(g).name}'s, and no other`, want.every((w) => seen.some((s) => s.includes(w))) && (g.phase !== "discard" || before.hand === null), { want, seen, hand: before.hand });
    }
    const back = async (how, at) => {
      if (!(await inPlay(at))) return check(`${how} ${name}: back on the board`, false, (await read(at)).screen);
      const after = await view(at);
      const now = await read(at);
      await shot(at, `${name} ${how}`);
      check(`${how} ${name}: the same screen, word for word and button for button`, same(after, before), differ(before, after));
      check(`${how} ${name}: no other hand is ever drawn`, now.hands.length === Number(before.hand !== null) && now.hands.every((h) => h === before.hand), { before: before.hand, drawn: now.hands });
      check(`${how} ${name}: the same game, seat and log, as pass and play`, same(now.state, g) && same(now.log, was.log) && now.mode === "hotseat" && now.localId === was.localId && now.seatCount === g.players.length, { mode: now.mode, seq: [g.seq, now.state.seq] });
      check(`${how} ${name}: no notice and no sound of an earlier move`, now.notices.length === 0 && now.sounds.length === 0, [now.notices, now.sounds]);
      return now;
    };
    await page.reload();
    const now = await back("reload", page);
    if (now) check(`reload ${name}: straight to the board, no title`, now.titles === 0);

    const later = await page.context().newPage();
    watch(later);
    await later.goto(URL_);
    await button(later, "Continue game").waitFor({ timeout: STEP_MS }).catch(() => {});
    await shot(later, `${name} title`);
    check(`${name}: the title shows no hand and names no seat`, await later.evaluate(() => !window.__hand() && !/Seat \d/.test(document.body.innerText)));
    await button(later, "Continue game").tap({ timeout: STEP_MS }).catch(() => {});
    if (!(await back("Continue", later))) return page.context().close();

    // The same moves in the page and on the untouched game here.
    steer();
    const moves = [];
    let want = g;
    while (want.phase !== "over") {
      const m = move(want);
      moves.push([m.action, m.who]);
      want = m.next;
    }
    await later.evaluate(steer);
    const got = await later.evaluate((moves) => {
      const game = window.__emberisle;
      for (const [action, who] of moves) {
        const res = game.getState().dispatch(action, who);
        if (!res.ok) return res.error;
      }
      return game.getState().state;
    }, moves);
    check(`${name}: played to the end, move for move as without the reload`, same(got, want), { turn: got?.turn, got: typeof got === "string" ? got : undefined });
    const left = await stored(later);
    check(`${name}: a finished game leaves no save`, !left.save && !left.tab, left);
    await page.context().close();
  };

  // 2. What was said once is not said again.
  const once = async () => {
    const main = structuredClone(CASES["in a main turn, holding a fortune"]);
    Object.assign(main.players.find((p) => p.id === "p1").resources, { wool: 2, grain: 2, ore: 2 });
    const acts = {
      "a bought fortune": [main, { type: "buyCard" }],
      "a theft": [CASES["at a wayfarer move"], null],
      "End turn": [main, { type: "endTurn" }],
    };
    for (const [name, [g, given]] of Object.entries(acts)) {
      const action = given ?? move(g).action;
      const { error } = applyAction(g, g.current, action);
      if (error) {
        check(`${name}: the move is legal`, false, error);
        continue;
      }
      const page = await open();
      await start(page, g);
      await view(page);
      await page.evaluate((a) => window.__emberisle.getState().dispatch(a), action);
      const before = await view(page);
      await page.reload();
      await inPlay(page);
      const after = await view(page);
      const now = await read(page);
      check(`reload after ${name}: the same screen, and nothing said again`, same(after.hand, before.hand) && differ(before, after).new.length === 0 && now.notices.length === 0 && now.sounds.length === 0, { ...differ(before, after), notices: now.notices, sounds: now.sounds });
      check(`reload after ${name}: no other hand is ever drawn`, now.hands.every((h) => h === before.hand), now.hands);

      // The same move and a reload in one moment.
      await put(page, g);
      const loaded = page.waitForEvent("load");
      const seq = await page.evaluate((a) => {
        window.__emberisle.getState().dispatch(a);
        location.reload();
        return window.__emberisle.getState().state.seq;
      }, action);
      await loaded;
      await inPlay(page);
      const quick = await view(page);
      const then = await read(page);
      check(`${name} and a reload at once: the screen that move leads to`, then.state?.seq === seq && quick.hand === before.hand && then.hands.every((h) => h === before.hand), { hands: then.hands, want: before.hand });
      await page.context().close();
    }
  };

  // 3. Saves that fit no seat's view. Each is planted with this tab's mark, so the page load tries it.
  const unclear = async () => {
    const page = await open();
    const save = async (g) => {
      await start(page, g);
      return (await stored(page)).save?.replace(/^\d+:\w+:/, "") ?? "{}";
    };
    const roll = await save(CASES["before a roll"]);
    await page.evaluate(() => window.__emberisle.getState().goTitle());
    const discard = await save(CASES["at a discard on another seat's turn"]);
    const sum = (text) => {
      let h = 0x811c9dc5;
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
      return (h >>> 0).toString(36);
    };
    const edit = (body, f) => {
      const o = JSON.parse(body);
      if (o.state) f(o.state);
      const text = JSON.stringify(o);
      return `1:${sum(text)}:${text}`;
    };
    const BAD = {
      "whose turn is nobody's": edit(roll, (s) => (s.current = "p9")),
      "with a bot in one seat": edit(roll, (s) => (s.players[1].kind = "bot")),
      "at a discard nobody owes": edit(discard, (s) => (s.discardNeeded = {})),
      "at a discard a stranger owes": edit(discard, (s) => (s.discardNeeded = { p9: 4 })),
      "with one seat's hand missing": edit(roll, (s) => delete s.players[3].resources.ore),
      "changed by hand": `1:${sum(roll)}:${roll.replace('"current":"p2"', '"current":"p1"')}`,
    };
    for (const [name, raw] of Object.entries(BAD)) {
      await page.evaluate(() => window.__emberisle.getState().goTitle());
      await page.evaluate(([k, t, raw]) => (localStorage.setItem(k, raw), sessionStorage.setItem(t, String(JSON.parse(raw.replace(/^\d+:\w+:/, "")).state?.seed))), [KEY, TAB, raw]);
      await page.reload();
      const up = await button(page, "Pass and play").waitFor({ timeout: STEP_MS }).then(() => true, () => false);
      const gone = await page.waitForFunction((k) => !localStorage.getItem(k), KEY, { timeout: STEP_MS }).then(() => true, () => false);
      const { hands, screen } = await read(page);
      check(`a save ${name}: dropped, on the title, no hand drawn`, up && gone && screen === "title" && hands.length === 0, { up, gone, screen, hands });
    }
    await start(page);
    check("the title works after them: pass and play starts", (await read(page)).mode === "hotseat");
    await page.context().close();
  };

  // 3b. Another seat's discard hides the roller's hand once the bar for it has loaded. A slow bar never lets that hand show, and
  // one that can't load leaves the title, with the game still on offer.
  const slowBar = async () => {
    const g = CASES["at a discard on another seat's turn"];
    const page = await open();
    await start(page, g);
    const before = await view(page);
    let held = 0;
    await page.route(/\/losses-/, async (route) => {
      held++;
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.reload();
    const up = await inPlay(page);
    const after = await view(page);
    const { hands } = await read(page);
    check("a discard bar that loads slowly: the same screen, and the roller's hand never shows", up && held > 0 && same(after, before) && hands.length === 0, { held, hands, ...differ(before, after) });
    await page.unroute(/\/losses-/);
    await page.route(/\/losses-/, (route) => route.abort());
    await page.reload();
    const offered = await button(page, "Continue game").waitFor({ timeout: STEP_MS }).then(() => true, () => false);
    const now = await read(page);
    check("a discard bar that can't load: the title offers the game, and no hand shows", offered && now.screen === "title" && now.hands.length === 0, now.hands);
    await page.unroute(/\/losses-/);
    await button(page, "Continue game").tap({ timeout: STEP_MS });
    check("and Continue game works once it loads", (await inPlay(page)) && same(await view(page), before) && (await read(page)).hands.length === 0);
    await page.context().close();
  };

  // 3c. The title reloads itself once after a file failed to load (lazy.ts). A press on Continue game that is still loading as it
  // does goes on to the game all the same.
  const reloadUnderPress = async () => {
    const page = await open();
    await start(page, CASES["before a roll"]);
    const before = await view(page);
    await page.route(/\/losses-/, (route) => route.abort());
    await page.reload();
    await button(page, "Continue game").waitFor({ timeout: STEP_MS });
    // The press's own try gets no answer before the reload.
    await page.unroute(/\/losses-/);
    await page.route(/\/losses-[^?]*\?retry=/, () => {});
    const itself = page.waitForEvent("load", { timeout: STEP_MS }).then(() => true, () => false);
    await page.evaluate(() => (window.__pressed = true));
    await button(page, "Continue game").tap({ timeout: STEP_MS });
    const reloaded = (await itself) && !(await page.evaluate(() => window.__pressed));
    const up = await inPlay(page);
    check("the title's own reload does not lose a press on Continue game", reloaded && up && same(await view(page), before), { reloaded, up });
    await page.context().close();
  };

  // 4. One save, the newest of either kind.
  const newest = async () => {
    const page = await open();
    await start(page, CASES["before a roll"]);
    const seed = async (at) => /"seed":(\d+)/.exec((await stored(at)).save ?? "")?.[1];
    check("a pass and play game is saved", (await seed(page)) === String(CASES["before a roll"].seed));
    const later = await page.context().newPage();
    watch(later);
    await later.goto(URL_);
    await start(later, null, "Play with bots");
    const bots = String((await read(later)).state.seed);
    await later.waitForFunction(([k, s]) => localStorage.getItem(k)?.includes(`"seed":${s},`), [KEY, bots], { timeout: STEP_MS }).catch(() => {});
    check("a practice game takes its place", (await seed(later)) === bots);
    await later.evaluate(() => window.__emberisle.getState().goTitle());
    await start(later);
    const own = String((await read(later)).state.seed);
    check("a new pass and play game takes the place of an older game", (await seed(later)) === own);
    await page.evaluate(() => window.__emberisle.getState().dispatch({ type: "roll" }));
    check("the older tab does not write over it", (await seed(later)) === own);

    await button(later, "Table menu").tap({ timeout: STEP_MS });
    await later.getByRole("button", { name: /^Leave/ }).first().tap({ timeout: STEP_MS });
    if ((await read(later)).screen === "play") await later.getByRole("button", { name: /^Leave/ }).last().tap({ timeout: STEP_MS });
    await button(later, "Pass and play").waitFor({ timeout: STEP_MS });
    const left = await stored(later);
    check("a game left by the menu leaves no save and no offer", !left.save && !left.tab && !(await button(later, "Continue game").count()), left);
    await page.context().close();
  };

  // Every job has a browser context of its own, so four run at a time.
  const jobs = [once, unclear, slowBar, reloadUnderPress, newest, ...Object.entries(CASES).map((c) => () => moment(c))];
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let job; (job = jobs.shift()); ) await job().catch((e) => check(String(e.message).split("\n")[0], false));
  }));
  check("no page errors", errors.length === 0, errors);
} catch (e) {
  console.log("FAIL", e.stack ?? e.message);
  failed++;
} finally {
  await browser.close();
}
console.log(failed ? `pass-and-play-save prove: ${failed} FAILED` : "pass-and-play-save prove ok");
process.exit(failed ? 1 : 0);
