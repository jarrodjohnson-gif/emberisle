// #3099: a practice game with bots survives a reload, Back and a closed tab.
//   1. A reload in setup, on your turn, in a bot's turn, at a discard, at a wayfarer move and in a five-seat game comes back to
//      the same state and log, straight to the board with no title in between; the game played on from there is move for move
//      the game that was never reloaded, to its end. A die is drawn from the browser's own randomness as it is rolled, never
//      kept in the game, so both games draw from one steered row of numbers; thefts and cards come from the saved state alone.
//      A roll stays rolled: a reload in the same moment brings back the same dice, never a new throw.
//   2. The bots go on by themselves, a bot that had its one ask this turn does not ask again, and an open offer is gone.
//   3. Back and then Forward keeps the game. A later visit offers it on the title, and a join link still opens the title.
//   4. A damaged, foreign, older or unplayable save, a failed drawing, and blocked or full storage each give a working title.
//   5. A finished, a left and a new game leave no old save behind, and a hotseat game is saved in its turn.
//   6. A saved seat at an online table in play goes back to that table, not to the practice game.
//   7. The title with Continue game fits: 44 px buttons inside the card, words whole, and one primary button.
// The real host serves the built game. SHOTS=<dir> saves the title with its offer at each size.
// Run: npm run build, then npm run practice-save-prove
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) failed++;
};

// The seat that moves next, and the bots' choice for it. The same rule plays the browser's games below.
const mover = (g) => (g.phase === "discard" ? Object.keys(g.discardNeeded).find((id) => g.discardNeeded[id] > 0) : g.current);
const step = (g) => {
  const who = mover(g);
  const res = applyAction(g, who, chooseBotAction(g, who));
  if (res.error) throw new Error(res.error);
  return res.state;
};
// The rest of a game: every move in order, with who makes it, and how it ends.
function playOut(g) {
  steer();
  const moves = [];
  while (g.phase !== "over") {
    const who = mover(g);
    const move = chooseBotAction(g, who);
    moves.push([move, who]);
    g = applyAction(g, who, move).state;
  }
  return { moves, end: g };
}
// The first state `want` takes, from the first seed that has one: the same state in every run.
function find(want, seats = 4) {
  steer();
  for (let seed = 1; seed < 60; seed++) {
    const o = { humans: [{ name: "Ember" }], bots: seats - 1, seed };
    let g = seats > 4 ? createExpandedGame(o) : createGame(o);
    for (let n = 0; g.phase !== "over" && n < 5000; n++) {
      if (want(g)) return g;
      g = step(g);
    }
  }
  throw new Error("no such state");
}
const mine = (g) => g.current === "p0";
// All but the first come late in a game, so playing it out afterwards is short.
const CASES = {
  "in setup": find((g) => g.phase === "setupSettle" && mine(g) && g.setupIndex > 0),
  "on your turn, before the roll": find((g) => g.phase === "roll" && mine(g) && g.turn > 20),
  "in a bot's turn": find((g) => g.phase === "main" && !mine(g) && g.turn > 20),
  "at your discard": find((g) => g.phase === "discard" && g.discardNeeded.p0 > 0 && g.turn > 16),
  "at your wayfarer move": find((g) => g.phase === "robber" && mine(g) && g.turn > 16),
  "in a five-seat game": find((g) => g.phase === "roll" && mine(g) && g.turn > 12, 5),
};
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
// A state the way the store keeps it: through JSON, so an absent field and an undefined one read alike.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sum = (text) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};
const sealed = (body, version = 1) => `${version}:${sum(body)}:${body}`;

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(`${DIST}index.html`)) {
  console.log("FAIL no dist/index.html: run npm run build first");
  process.exit(1);
}
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-practice-save-"));
// The online table of part 6, in play before the host starts.
const CODE = "SAVE";
const online0 = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Dune" }], bots: 0, seed: 14 });
const seats = online0.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `fixture-${p.id}` }));
writeFileSync(path.join(rooms, `${CODE}.json`), JSON.stringify({ code: CODE, host: "s0", next: 3, chat: [], chatSeq: 0, game: online0, seats, shape: 2, savedAt: Date.now() }));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", DIST, ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: path.join(rooms, "results"), TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" },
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
async function open({ width = 390, height = 844, init, url = URL_, watched = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await context.addInitScript(() => {
    // This proof reads the store and the page, not the island, so the software GL draws nothing.
    for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    // `held` keeps the bots still from the page's first moment, so a restored state can be read before anyone moves.
    let game;
    Object.defineProperty(window, "__emberisle", {
      configurable: true,
      get: () => game,
      set(v) {
        if (game === v) return;
        game = v;
        window.__runBots = v.getState().runBots;
        try {
          if (sessionStorage.getItem("held")) v.setState({ runBots: () => {} });
        } catch {}
      },
    });
    window.__titles = 0;
    new MutationObserver(() => document.querySelector('[data-testid="title-card"]') && window.__titles++).observe(document, { childList: true, subtree: true });
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  if (watched) watch(page);
  await page.goto(url);
  return page;
}
function watch(page) {
  page.on("pageerror", (e) => errors.push(String(e)));
}
const hold = (page) =>
  page.evaluate(() => {
    sessionStorage.setItem("held", "1");
    window.__emberisle.setState({ runBots: () => {} });
  });
const release = (page) =>
  page.evaluate(() => {
    sessionStorage.removeItem("held");
    window.__emberisle.setState({ runBots: window.__runBots });
  });
const botsButton = (page) => page.getByRole("button", { name: "Play with bots", exact: true });
const offer = (page) => page.getByRole("button", { name: "Continue game", exact: true });
const inPlay = (page, ms = STEP_MS) => page.waitForFunction(() => window.__emberisle?.getState().screen === "play" && window.__emberisle.getState().state, null, { timeout: ms }).then(() => true, () => false);
const read = (page) =>
  page.evaluate(() => {
    const s = window.__emberisle.getState();
    return { screen: s.screen, mode: s.mode, state: s.state, log: s.gameLog, offer: s.offer, seatCount: s.seatCount ?? null, wayfarer: s.wayfarerChoices.ai ?? null, titles: window.__titles };
  });
const stored = (page) => page.evaluate(([k, t]) => ({ save: localStorage.getItem(k), tab: sessionStorage.getItem(t) }), [KEY, TAB]);
// Play with bots by its button, then this state on the table.
async function start(page, g) {
  await botsButton(page).tap();
  await inPlay(page);
  await hold(page);
  if (!g) return;
  await page.evaluate((g) => window.__emberisle.setState({ state: g, gameLog: g.log.map((text, at) => ({ at, text })), seatCount: g.players.length }), g);
  await page.waitForFunction(([k, seq]) => localStorage.getItem(k)?.includes(`"seq":${seq},`), [KEY, g.seq], { timeout: STEP_MS }).catch(() => {});
}
async function titleWorks(page, name) {
  const up = await botsButton(page).waitFor({ timeout: STEP_MS }).then(() => true, () => false);
  await offer(page).waitFor({ state: "hidden", timeout: STEP_MS }).catch(() => {});
  const offered = await offer(page).count();
  if (up) await botsButton(page).tap();
  const plays = up && (await inPlay(page));
  check(name, up && !offered && plays, { up, offered, plays });
}

try {
  // 1. Reload at each kind of moment.
  const moment = async ([name, g]) => {
    const page = await open();
    await start(page, g);
    const before = await read(page);
    await page.reload();
    if (!(await inPlay(page))) {
      check(`reload ${name}: back on the board`, false, await page.evaluate(() => window.__emberisle?.getState().screen));
      return page.context().close();
    }
    const after = await read(page);
    check(`reload ${name}: the same board, hands, fortunes, turn and log`, same(after.state, before.state) && same(after.state, g) && same(after.log, before.log), { seq: [g.seq, after.state.seq] });
    check(`reload ${name}: straight to the board, no title`, after.titles === 0 && after.mode === "ai", { titles: after.titles });
    check(`reload ${name}: Play again would deal the same table`, after.seatCount === g.players.length && after.wayfarer === (g.wayfarerMode ?? "on"), after);
    // Setup has no hand on screen yet. The discard bar hides the hand once it has loaded (styles.css), so that is what to wait for.
    if (name !== "in setup") await page.getByTestId(name === "at your discard" ? "discard-pick" : "hand-dock").waitFor({ timeout: STEP_MS });

    // The same moves on the restored game in the page and on the untouched one here.
    const { moves, end: want } = playOut(g);
    await page.evaluate(steer);
    const got = await page.evaluate((moves) => {
      const game = window.__emberisle;
      for (const [move, who] of moves) {
        const res = game.getState().dispatch(move, who);
        if (!res.ok) return res.error;
      }
      return game.getState().state;
    }, moves);
    check(`reload ${name}: played to the end, move for move as without the reload (${want.players.find((p) => p.id === want.winner).name} wins on turn ${want.turn})`, same(got, want), { turn: got?.turn, winner: got?.winner });
    const left = await stored(page);
    check(`finished ${name}: no save behind`, !left.save && !left.tab, left);
    await page.context().close();
  };

  // 1b. The next roll, by its button.
  const ways = async () => {
    const g = CASES["on your turn, before the roll"];
    const page = await open();
    await start(page, g);
    await page.reload();
    await inPlay(page);
    await page.evaluate(steer);
    await page.getByRole("button", { name: /^Roll/ }).first().tap({ timeout: STEP_MS });
    const dice = await page.waitForFunction(() => window.__emberisle.getState().state.dice, null, { timeout: STEP_MS }).then((h) => h.jsonValue(), () => null);
    steer();
    const want = applyAction(g, "p0", { type: "roll" }).state.dice;
    check(`the next roll by its button is ${want.join(" and ")}, as without the reload`, same(dice, want), dice);

    // A roll and a reload in the same moment, five times: the dice stay as they fell.
    for (let n = 1; n <= 5; n++) {
      const once = await open();
      await start(once, g);
      const loaded = once.waitForEvent("load");
      const fell = await once.evaluate(() => {
        window.__emberisle.getState().dispatch({ type: "roll" });
        location.reload();
        return window.__emberisle.getState().state.dice;
      });
      await loaded;
      await inPlay(once);
      const { state } = await read(once);
      check(`a roll and a reload at once, ${n}: the dice stay ${fell?.join(" and ")}`, !!fell && same(state?.dice, fell), state?.dice);
      await once.context().close();
    }

    // 3. Back, then Forward.
    await hold(page);
    const seq = (await read(page)).state?.seq;
    await page.goto("about:blank");
    await page.goBack();
    check("Back to the game: on the board at the same move", (await inPlay(page)) && (await read(page)).state.seq === seq);
    await page.goBack();
    await page.goForward();
    check("Back, then Forward: on the board at the same move", (await inPlay(page)) && (await read(page)).state.seq === seq);

    // A join link in the same tab opens the title for the link; the game is still offered to a later visit.
    await page.goto(`${URL_}?code=K7QP`);
    check("a join link opens its own title", await page.getByTestId("join-table").waitFor({ timeout: STEP_MS }).then(() => true, () => false));
    const later = await page.context().newPage();
    watch(later);
    await later.goto(URL_);
    check("a later visit opens on the title with Continue game", await offer(later).waitFor({ timeout: STEP_MS }).then(() => true, () => false));
    await later.reload();
    await botsButton(later).waitFor({ timeout: STEP_MS });
    check("a reload of that title stays on the title", (await read(later)).screen === "title");
    await offer(later).tap().catch(() => {});
    check("Continue game: on the board at the same move", (await inPlay(later)) && (await read(later)).state.seq === seq);
    await later.context().close();
  };

  // 2. The bots go on; an ask made this turn is not made twice; an open offer is dropped.
  const bots = async () => {
    const page = await open();
    // A bot about to roll: it can do nothing else first, such as ask the table and wait.
    await start(page, find((g) => g.phase === "roll" && !mine(g) && g.turn > 8));
    // Held up to here, so the move count is read before the bots go on.
    await page.reload();
    await inPlay(page);
    const { seq } = (await read(page)).state;
    await release(page);
    check("the bots go on by themselves after a reload", await page.waitForFunction((n) => window.__emberisle.getState().state.seq > n, seq, { timeout: STEP_MS }).then(() => true, () => false));
    await page.context().close();

    // As practice-trade-prove: p2 lacks one wheat for a stronghold, so it asks once on its turn.
    const ask = structuredClone(CASES["in a bot's turn"]);
    Object.assign(ask, { phase: "main", current: "p2", dice: [3, 4], seq: ask.seq + 1 });
    const hands = { p0: { grain: 1, clay: 1 }, p1: { clay: 1 }, p2: { grain: 2, ore: 2, wool: 2 }, p3: { timber: 1 } };
    for (const p of ask.players) p.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, ...hands[p.id] };
    for (const r of Object.keys(ask.bank)) ask.bank[r] = 19 - ask.players.reduce((n, p) => n + p.resources[r], 0);
    const asked = await open();
    await start(asked, ask);
    await release(asked);
    const opened = await asked.waitForFunction(() => window.__emberisle.getState().offer?.from === "p2", null, { timeout: STEP_MS }).then(() => true, () => false);
    // Held over the reload, so the count starts before the bots do.
    await hold(asked);
    await asked.reload();
    await inPlay(asked);
    const again = await asked.evaluate(
      () =>
        new Promise((done) => {
          const g = window.__emberisle;
          let offers = g.getState().offer ? 1 : 0;
          const stop = g.subscribe((s) => {
            if (s.state.current !== "p2") return stop(), done({ offers });
            if (s.offer) offers++;
          });
          setTimeout(() => done({ offers, stuck: g.getState().state.seq }), 15_000);
          sessionStorage.removeItem("held");
          g.setState({ runBots: window.__runBots });
        }),
    );
    check("an open offer is dropped, its bot does not ask twice, and the turn ends", opened && again.offers === 0 && !again.stuck, { opened, ...again });
    await asked.context().close();
  };

  // 4. Saves that must never reach the table. Each is planted with this tab's mark, so the page load tries it.
  const saves = async () => {
    const page = await open();
    await start(page, CASES["on your turn, before the roll"]);
    const good = (await stored(page)).save ?? "";
    const body = good.replace(/^\d+:\w+:/, "") || "{}";
    const edit = (f) => {
      const o = JSON.parse(body);
      if (o.state) f(o);
      return sealed(JSON.stringify(o));
    };
    const BAD = {
      "cut short": good.slice(0, good.length / 2),
      "one digit changed": good.replace('"seq":', '"seq":1'),
      "not a save": "hello",
      "plain JSON": '{"state":null}',
      empty: "",
      "from another version": sealed(body, 2),
      "without a game": sealed('{"state":null,"log":[],"asked":"","declined":[]}'),
      "without players": edit((o) => (o.state.players = [])),
      "without a wayfarer hex": edit((o) => (o.state.robberHex = "nowhere")),
      "without a bank": edit((o) => delete o.state.bank),
      "with a hand that is no number": edit((o) => (o.state.players[1].resources.ore = null)),
      "of an unknown phase": edit((o) => (o.state.phase = "market")),
    };
    for (const [name, raw] of Object.entries(BAD)) {
      // Left first, so the old page writes nothing over the planted save on its way out.
      await page.evaluate(() => window.__emberisle.getState().goTitle());
      await page.evaluate(([k, t, raw]) => (localStorage.setItem(k, raw), sessionStorage.setItem(t, "1")), [KEY, TAB, raw]);
      await page.reload();
      await botsButton(page).waitFor({ timeout: STEP_MS });
      const gone = await page.waitForFunction((k) => !localStorage.getItem(k), KEY, { timeout: STEP_MS }).then(() => true, () => false);
      await titleWorks(page, `a save ${name}: removed, and the title works`);
      if (!gone) check(`a save ${name} is removed`, false);
    }
    await page.context().close();

  };
  const storage = async () => {
    // A table whose drawing fails: its Reload opens the title, not the same failure.
    // The drawing error itself is this step's own, so its page is not watched.
    const broken = await open({ watched: false });
    await start(broken, CASES["on your turn, before the roll"]);
    await broken.evaluate(() => {
      const g = window.__emberisle;
      const { state } = g.getState();
      g.setState({ state: { ...state, seq: state.seq + 1, players: state.players.map((p) => ({ ...p, hidden: undefined })) } });
    });
    const reload = broken.getByTestId("table-recovery").getByRole("button", { name: "Reload" });
    const caught = await reload.waitFor({ timeout: STEP_MS }).then(() => true, () => false);
    if (caught) await reload.tap();
    await botsButton(broken).waitFor({ timeout: STEP_MS }).catch(() => {});
    check("a table that cannot be drawn: Reload opens the title", caught && (await read(broken)).screen === "title");
    await broken.context().close();

    const blocked = await open({
      init: () => {
        for (const k of ["localStorage", "sessionStorage"]) Object.defineProperty(window, k, { get: () => { throw new DOMException("blocked", "SecurityError"); } });
      },
    });
    await botsButton(blocked).tap();
    const played = await inPlay(blocked);
    await blocked.reload();
    await titleWorks(blocked, "blocked storage: the game plays, and a reload gives a working title");
    if (!played) check("blocked storage: the game starts", false);
    await blocked.context().close();

    // Full storage: an older game must not come back in place of the one that could not be saved.
    const full = await open();
    await start(full, CASES["on your turn, before the roll"]);
    await full.evaluate((k) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, v) {
        if (key === k) throw new DOMException("full", "QuotaExceededError");
        return set.call(this, key, v);
      };
      window.__emberisle.getState().dispatch({ type: "roll" });
    }, KEY);
    const rolled = await read(full);
    await full.reload();
    await titleWorks(full, "full storage: the game plays on, and a reload gives a working title");
    if (!rolled.state?.dice) check("full storage: the roll went through", false);
    await full.context().close();
  };

  // 5. Left, new and hotseat games.
  const leaves = async () => {
    const page = await open();
    await start(page, CASES["on your turn, before the roll"]);
    const kept = await stored(page);
    await page.getByRole("button", { name: "Table menu" }).tap({ timeout: STEP_MS });
    await page.getByRole("button", { name: /^Leave/ }).first().tap({ timeout: STEP_MS });
    const sure = page.getByRole("button", { name: /^Leave/ }).last();
    if ((await read(page)).screen === "play") await sure.tap({ timeout: STEP_MS });
    await botsButton(page).waitFor({ timeout: STEP_MS });
    const left = await stored(page);
    check("a game left by the menu leaves no save behind", !!kept.save && !left.save && !left.tab && !(await offer(page).count()), { kept: !!kept.save, left });

    await start(page, CASES["on your turn, before the roll"]);
    const later = await page.context().newPage();
    watch(later);
    await later.goto(URL_);
    await offer(later).waitFor({ timeout: STEP_MS }).catch(() => {});
    await start(later);
    const seed = (await read(later)).state.seed;
    await later.waitForFunction(([t, s]) => sessionStorage.getItem(t) === `${s}`, [TAB, seed], { timeout: STEP_MS }).catch(() => {});
    check("a new practice game takes the old one's place", !!(await stored(later)).save?.includes(`"seed":${seed},`));
    await later.evaluate(() => window.__emberisle.getState().goTitle());
    await later.getByRole("button", { name: "Pass and play", exact: true }).tap();
    await inPlay(later);
    // The save module is in memory here, so the hotseat game is written at once.
    check("a hotseat game is saved in its turn", !!(await stored(later)).save?.includes(`"seed":${(await read(later)).state.seed},`));
    await later.context().close();
  };

  // 5b. Two tabs. The one that saved last keeps the save, and the older one neither overwrites nor removes it.
  const tabs = async () => {
    const g = CASES["on your turn, before the roll"];
    const old = await open();
    await start(old, g);
    const next = await old.context().newPage();
    watch(next);
    await next.addInitScript(() => sessionStorage.setItem("held", "1"));
    await next.goto(URL_);
    await offer(next).tap({ timeout: STEP_MS });
    await inPlay(next);
    // Each tab is a process of its own, and a write reaches the other one a moment later: read the save once both see the same.
    const saved = async () => {
      const end = Date.now() + STEP_MS;
      for (;;) {
        const [a, b] = [(await stored(old)).save, (await stored(next)).save];
        if (a === b || Date.now() > end) return b;
      }
    };
    // The older tab may still have bots moving, so its next move comes before the newer tab's first.
    const taken = await saved();
    await old.evaluate(() => window.__emberisle.setState((s) => ({ state: { ...s.state, seq: s.state.seq + 5 } })));
    check("two tabs: Continue takes the save over at once", !!taken && (await stored(next)).save === taken);

    const roll = (page) => page.evaluate(() => (window.__emberisle.getState().dispatch({ type: "roll" }), window.__emberisle.getState().state.dice));
    // Headless tabs are never hidden, so the two events that write a save are sent by hand.
    const wake = (page) => page.evaluate(() => (document.dispatchEvent(new Event("visibilitychange")), window.dispatchEvent(new Event("pagehide"))));

    await roll(next);
    const newest = await saved();
    check("two tabs: the tab that goes on with the game saves it", !!newest?.includes(`"seq":${g.seq + 1},`));
    await wake(old);
    check("two tabs: showing or hiding the older tab writes nothing", (await saved()) === newest);
    await roll(old);
    check("two tabs: a roll in the older tab is not saved", (await saved()) === newest);
    const dice = (await read(next)).state.dice;
    await old.reload();
    await inPlay(old);
    check("two tabs: a reload of the older tab has the newer tab's dice", same((await read(old)).state?.dice, dice));

    // That reload took the save over, until a reload of the other tab takes it back.
    const reloaded = await saved();
    await wake(next);
    check("two tabs: the reloaded tab keeps the save", !!reloaded && (await saved()) === reloaded);
    await next.reload();
    await inPlay(next);
    await next.evaluate(() => window.__emberisle.getState().goTitle());
    check("two tabs: leaving the game removes the save", !(await saved()));
    await wake(old);
    check("two tabs: the older tab does not bring a left game back", !(await saved()));

    await start(next);
    const fresh = await saved();
    check("two tabs: a new game is saved", !!fresh?.includes(`"seed":${(await read(next)).state.seed},`));
    await wake(old);
    check("two tabs: the older tab does not replace a new game", (await saved()) === fresh);
    await old.evaluate(() => window.__emberisle.getState().goTitle());
    check("two tabs: leaving the older game keeps the new game's save", (await saved()) === fresh);

    // The older tab deals again: now its game is the newest.
    await start(old);
    const again = await saved();
    check("two tabs: a new deal in the older tab takes the save over", !!again?.includes(`"seed":${(await read(old)).state.seed},`));
    await wake(next);
    check("two tabs: and the other tab is now the older one", (await saved()) === again);
    await old.context().close();
  };

  // 5c. The chunk that saves cannot load: the older game is not offered in place of the new one.
  const offline = async () => {
    const page = await open();
    await start(page, CASES["on your turn, before the roll"]);
    const later = await page.context().newPage();
    watch(later);
    await later.route(/practice-save/, (r) => r.abort());
    await later.goto(URL_);
    await start(later);
    check("a new game whose save code cannot load still drops the older save", !(await stored(later)).save);
    await page.context().close();
  };

  // 6. A seat at an online table in play goes first.
  const online = async () => {
    const page = await open();
    await start(page, CASES["on your turn, before the roll"]);
    await page.evaluate((code) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: "fixture-p0" }));
      localStorage.setItem("emberisle-seat-live", code);
    }, CODE);
    await page.reload();
    await inPlay(page);
    const at = await page.evaluate(() => ({ mode: window.__emberisle.getState().mode, code: window.__emberisle.getState().code, titles: window.__titles }));
    check("a seat at an online table in play goes back to that table", at.mode === "online" && at.code === CODE && at.titles === 0, at);
    check("the online seat is still saved", await page.evaluate(() => localStorage.getItem("emberisle-seat")?.includes("fixture-p0")));
    await page.context().close();
  };

  // 7. The title with its offer, at 100%, 150% and 200% text.
  const fits = async ([width, height]) => {
    const page = await open({ width, height });
    await start(page, CASES["on your turn, before the roll"]);
    const later = await page.context().newPage();
    watch(later);
    await later.goto(URL_);
    await offer(later).waitFor({ timeout: STEP_MS }).catch(() => {});
    for (const scale of [1, 1.5, 2]) {
      await later.evaluate((s) => (document.documentElement.style.fontSize = `${16 * s}px`), scale);
      const m = await later.evaluate(() => {
        const card = document.querySelector('[data-testid="title-card"]');
        const c = card.getBoundingClientRect();
        const buttons = [...card.querySelectorAll("button")].filter((b) => /^(Continue game|Play with bots)$/.test(b.textContent.trim()));
        return {
          names: buttons.map((b) => b.textContent.trim()),
          boxes: buttons.map((b) => b.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom].map(Math.round)),
          fills: buttons.map((b) => getComputedStyle(b).backgroundColor),
          fit: buttons.every((b) => {
            const r = b.getBoundingClientRect();
            return r.height >= 44 && r.left >= c.left && r.right <= c.right && b.scrollWidth <= b.clientWidth;
          }),
          apart: buttons.length === 2 && ((a, b) => a.right <= b.left || a.bottom <= b.top)(...buttons.map((b) => b.getBoundingClientRect())),
          card: card.scrollWidth <= card.clientWidth && c.top >= 0 && c.bottom <= innerHeight && c.left >= 0 && c.right <= innerWidth,
        };
      });
      check(`${width}x${height} at ${scale * 100}%: Continue game and Play with bots fit the card`, same(m.names, ["Continue game", "Play with bots"]) && m.fit && m.apart && m.card && m.fills[0] !== m.fills[1], m);
      if (SHOTS) await later.screenshot({ path: `${SHOTS}/title-${width}x${height}-${scale * 100}.png` });
    }
    await page.context().close();
  };
  const sizes = [[390, 844], [844, 390], [320, 568], [568, 320], [440, 956], [956, 440], [667, 375], [466, 678], [626, 890], [1280, 720]];

  // Every job has a browser context of its own, so three run at a time.
  const jobs = [saves, ways, bots, leaves, tabs, offline, online, storage, ...Object.entries(CASES).map((c) => () => moment(c)), ...sizes.map((size) => () => fits(size))];
  await Promise.all([1, 2, 3].map(async () => {
    for (let job; (job = jobs.shift()); ) await job().catch((e) => check(String(e.message).split("\n")[0], false));
  }));

  check("no page errors", errors.length === 0, errors);
} catch (e) {
  console.log("FAIL", e.stack ?? e.message);
  failed++;
} finally {
  await browser.close();
}
console.log(failed ? `practice-save prove: ${failed} FAILED` : "practice-save prove ok");
process.exit(failed ? 1 : 0);
