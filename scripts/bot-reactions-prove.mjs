// #3238: a bot's two-word reaction in a small bubble at its own seat (BotReaction.tsx, src/lib/game/bot-reactions.ts).
// A real practice game from "Play with bots", touch, at 390x844 and 844x390. Each move below is a real action through the
// store, from a rigged position:
// - the wayfarer lands on a bot's tile: "Blocked!" shows under that bot's seat, in its seat colour, hidden from screen
//   readers, clear of the island, the turn tray, the other seats and the Table menu, and is gone by 2 s;
// - nothing was written to the log, the saved game or the announcer for it;
// - a second reaction in the same turn shows nothing, and none shows while a sheet is open;
// - the other five lines, each from its own cause: "Ouch." (stolen from, and a discard on a seven), "Thank you." (a table
//   trade with it completes), "Longest path!" (it takes the award), "Nice spot." (someone founds an outpost on a corner it
//   could have built on), "So close." (it loses with 8 points or more);
// - the bubble runs the 1.5 s `bot-react` animation; under reduced motion it has none;
// - a bot's whole turn, on the page's own clock, takes the same time with the bubble as without it (the bubble's
//   component swapped for nothing, which is main), within 50 ms, in a turn where a reaction did show.
// Zero console errors. SHOTS=<dir> saves a picture of each line. Run: npm run bot-reactions-prove
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { pauseHealthClock } from "./health-clock.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const SHOTS = process.env.SHOTS;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// Vite-only, never in a build: the bubble's component swapped for one that draws nothing, which is the game as on main.
const without = {
  name: "bot-reactions-proof-off",
  enforce: "pre",
  transform(_source, id) {
    if (id.split("?")[0].endsWith("/src/components/game/BotReaction.tsx")) return { code: "export const REACT_MS = 0; export function BotReaction() { return null; }", map: null };
  },
};
const serve = async (plugins) => {
  const vite = await createServer({ plugins, server: { host: "127.0.0.1", port: 0 }, logLevel: "error", ...(plugins.length ? { cacheDir: "node_modules/.vite-bot-reactions-off" } : {}) });
  await vite.listen();
  return { vite, url: `http://127.0.0.1:${vite.httpServer.address().port}/` };
};
const on = await serve([]);
const off = await serve([without]);
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const fails = [];
let oks = 0;
const check = (name, fn) => {
  try {
    fn();
    oks++;
    console.log(`ok   ${name}`);
  } catch (e) {
    fails.push(name);
    console.log(`FAIL ${name}: ${e.message}`);
  }
};

// Runs before the page: a fixed Math.random (a bot's answer delay uses it, and both timed games must draw the same), and a record of every bubble, kept by a
// MutationObserver so a bubble that a sheet takes down at once is still seen.
const prepare = () => {
  Math.random = () => 0.5;
  localStorage.setItem("emberisle-name", "Jarrod");
  localStorage.setItem("emberisle-first-game-coach", '"done"');
  window.__reacts = [];
  const seen = new WeakSet();
  const look = () => {
    const el = document.querySelector('[data-testid="bot-react"]');
    const last = window.__reacts.at(-1);
    if (el && !seen.has(el)) {
      seen.add(el);
      window.__reacts.push({ kind: el.dataset.kind, seat: el.dataset.seat, text: el.textContent, at: performance.now(), gone: null });
    } else if (!el && last && last.gone === null) last.gone = performance.now();
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true });
};

const open = async (url, width, height, extra = {}) => {
  const { bare, clock, ...options } = extra;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  page.on("console", (m) => m.type() === "error" && errors.push(`${width}x${height}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${width}x${height}: ${e}`));
  await page.addInitScript(prepare);
  // The page's clock from its first line: a timer started before a later pause would otherwise stay a real one, and fire
  // by the wall clock in the middle of a timed turn.
  if (clock) await page.clock.install();
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state?.phase === "rollOff");
  // The bubble's listener is up (as on main, where there is none, in the game without it).
  if (!extra.bare) await page.locator('[data-testid="bot-react-idle"]').waitFor({ state: "attached" });
  return { context, page };
};

// A position in that same game: the main phase on turn 5, nothing built, every hand as given. `edit` then changes it, in
// the page, with these helpers: `me` and `bots` (players), `hexOf(i)` (a tile the wayfarer is not on), `corner(hex)` (a free
// corner of it with no neighbour built on), `build(player, vertex, kind)`, `chain(n)` (n joined free edges) and `put`.
const rig = (page, edit, arg) =>
  page.evaluate(
    ([edit, arg]) => {
      const game = window.__emberisle;
      const st = structuredClone(game.getState().state);
      const me = st.players.find((p) => p.id === game.getState().localId);
      const bots = st.players.filter((p) => p.kind === "bot");
      st.phase = "main";
      st.rollOff = null;
      st.current = me.id;
      st.dice = [3, 5];
      st.turn = (window.__turn = (window.__turn ?? 4) + 1);
      st.trade = null;
      st.discardNeeded = {};
      st.longestRoad = st.largestArmy = st.winner = null;
      for (const v of st.vertices) v.building = null;
      for (const e of st.edges) e.path = null;
      for (const p of st.players) p.resources = { timber: 2, clay: 2, wool: 2, grain: 2, ore: 2 };
      const near = (v) => st.edges.filter((e) => e.va === v.id || e.vb === v.id).map((e) => st.vertices.find((o) => o.id === (e.va === v.id ? e.vb : e.va)));
      const tools = {
        st, me, bots,
        hexOf: (i) => st.hexes.filter((h) => h.id !== st.robberHex)[i],
        corner: (hex) => st.vertices.find((v) => v.hexes.includes(hex.id) && !v.building && near(v).every((o) => !o.building)),
        build: (p, v, kind = "outpost") => { v.building = { playerId: p.id, kind }; },
        edgeAt: (v) => st.edges.find((e) => (e.va === v.id || e.vb === v.id) && !e.path),
        // n joined edges with no path on them, as one line: each next edge leaves from the far end of the last.
        chain: (n) => {
          const walk = (line, end, used) => {
            if (line.length === n) return line;
            for (const e of st.edges) {
              if (used.has(e.id) || (e.va !== end && e.vb !== end)) continue;
              const next = e.va === end ? e.vb : e.va;
              if (line.some((l) => l.va === next || l.vb === next)) continue;
              const got = walk([...line, e], next, new Set([...used, e.id]));
              if (got) return got;
            }
            return null;
          };
          for (const e of st.edges) {
            const got = walk([e], e.vb, new Set([e.id]));
            if (got) return got;
          }
        },
      };
      const out = new Function("t", "arg", `return (${edit})(t, arg)`)(tools, arg);
      st.seq++;
      game.setState({ state: st, banner: null, howTo: false, costs: false, tradeOpen: false, menuFor: null, offer: null });
      return out ?? null;
    },
    [edit.toString(), arg ?? null],
  );

const act = (page, action, as) => page.evaluate(([action, as]) => { const { ok, error } = window.__emberisle.getState().dispatch(action, as ?? undefined, !!as); return { ok, error }; }, [action, as ?? null]);
const reacts = (page) => page.evaluate(() => window.__reacts.map((r) => ({ ...r })));
const shown = (page) => page.locator('[data-testid="bot-react"]').waitFor({ state: "visible" });
const gone = (page) => page.waitForFunction(() => !document.querySelector('[data-testid="bot-react"]'));
const none = async (page, before) => {
  // Three frames after the move is in the store: a bubble would have been drawn in the first.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
  return (await reacts(page)).length === before;
};

const measure = (page, seat) =>
  page.evaluate((seat) => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const el = document.querySelector('[data-testid="bot-react"]');
    const st = window.__emberisle.getState().state;
    const style = getComputedStyle(el);
    return {
      bubble: box(el),
      seat: box(document.querySelector(`[data-testid="seat-${seat}"]`)),
      seats: [...document.querySelectorAll(".seat-card")].filter((c) => c.dataset.testid !== `seat-${seat}`).map(box),
      land: window.__isle.cueBoxes(st.hexes.map((h) => h.id)),
      tray: box(document.querySelector("[data-hud-stack]")),
      menu: box(document.querySelector('[aria-label="Table menu"]')),
      docks: [...document.querySelectorAll("[data-dock-inspection]")].map(box),
      hidden: el.getAttribute("aria-hidden"),
      dot: el.firstElementChild.style.background,
      color: st.players.find((p) => p.id === seat).color,
      animation: [style.animationName, style.animationDuration],
      background: style.backgroundColor,
      opacity: style.opacity,
      wide: [innerWidth, innerHeight],
    };
  }, seat);
const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// The wayfarer onto a tile only one bot has built on. That bot holds nothing, so nothing is stolen: "Blocked!".
const blockedRig = (t, i) => {
  const hex = t.hexOf(3);
  const bot = t.bots[i];
  t.build(bot, t.corner(hex));
  bot.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
  t.st.phase = "robber";
  return { hex: hex.id, bot: bot.id, name: bot.name };
};

const size = async (width, height) => {
  const tag = `${width}x${height}`;
  const { context, page } = await open(on.url, width, height);
  const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${tag}-${name}.png` }) : null);

  // The docks' buttons load with the first main phase; have them in before a bubble is timed against them.
  await rig(page, () => null);
  await page.locator("[data-dock-inspection]").first().waitFor({ state: "attached" });

  // 1. The wayfarer lands on each bot's tile in turn.
  for (const i of [0, 1, 2]) {
    const { hex, bot, name } = await rig(page, blockedRig, i);
    const before = await page.evaluate(() => ({ log: window.__emberisle.getState().state.log.length, said: document.querySelector('[role="status"], [aria-live]')?.textContent ?? "" }));
    await page.evaluate((hex) => window.__emberisle.getState().pickHex(hex), hex);
    await shown(page);
    const m = await measure(page, bot);
    // The docks' buttons come back with the main phase, in the same paint as the bubble.
    await page.locator("[data-dock-inspection]").first().waitFor({ state: "attached" });
    const settled = await page.locator('[data-testid="bot-react"]').count() ? await measure(page, bot) : null;
    const after = await page.evaluate(() => ({ state: window.__emberisle.getState().state, lives: [...document.querySelectorAll('[role="status"], [aria-live], [role="log"]')].map((el) => el.textContent).join("|"), saved: JSON.stringify(Object.entries(localStorage)) }));
    if (i === 0) await shot("blocked");
    const who = `${tag} ${name}`;
    check(`${who}: the wayfarer on its tile shows "Blocked!" at its seat`, () => {
      assert.equal(after.state.robberHex, hex);
      assert.ok(m.bubble.right > m.bubble.left && m.bubble.bottom > m.bubble.top, JSON.stringify(m.bubble));
    });
    const last = (await reacts(page)).at(-1);
    check(`${who}: the bubble is that bot's line, in its seat colour, hidden from screen readers`, () => {
      assert.deepEqual([last.kind, last.seat, last.text], ["blocked", bot, "Blocked!"]);
      assert.equal(m.hidden, "true");
      assert.ok(m.dot && m.color, JSON.stringify([m.dot, m.color]));
      assert.equal(m.background, "rgb(255, 255, 255)");
    });
    check(`${who}: the bubble sits under its seat`, () => {
      assert.ok(m.bubble.top >= m.seat.bottom && m.bubble.top <= m.seat.bottom + 16.5, JSON.stringify([m.bubble, m.seat]));
      assert.ok(m.bubble.left < m.seat.right && m.bubble.right > m.seat.left, `not under the seat's own span ${JSON.stringify([m.bubble, m.seat])}`);
      assert.ok(m.bubble.left >= 8 && m.bubble.right <= m.wide[0] - 8, JSON.stringify(m.bubble));
    });
    check(`${who}: the bubble is clear of the island, the tray, the other seats and the Table menu`, () => {
      assert.ok(m.land.length >= 19, `the island's ${m.land.length} tiles were measured`);
      for (const hexBox of m.land) assert.ok(!meet(m.bubble, hexBox), `on the island ${JSON.stringify([m.bubble, hexBox])}`);
      assert.ok(!meet(m.bubble, m.tray), `on the tray ${JSON.stringify([m.bubble, m.tray])}`);
      assert.ok(!meet(m.bubble, m.menu), `on the Table menu ${JSON.stringify([m.bubble, m.menu])}`);
      for (const other of m.seats) assert.ok(!meet(m.bubble, other), `on another seat ${JSON.stringify([m.bubble, other])}`);
    });
    check(`${who}: the bubble is clear of every dock's button, and still of the island and the tray`, () => {
      assert.ok(settled, "the bubble was still up when the dock buttons were in");
      assert.ok(settled.docks.length >= 9, `the ${settled.docks.length} dock buttons were measured`);
      for (const dock of settled.docks) assert.ok(!meet(settled.bubble, dock), `on a dock button ${JSON.stringify([settled.bubble, dock])}`);
      for (const hexBox of settled.land) assert.ok(!meet(settled.bubble, hexBox), `on the island ${JSON.stringify([settled.bubble, hexBox])}`);
      assert.ok(!meet(settled.bubble, settled.tray), `on the tray ${JSON.stringify([settled.bubble, settled.tray])}`);
    });
    check(`${who}: it runs the 1.5 s animation`, () => assert.deepEqual(m.animation, ["bot-react", "1.5s"]));
    check(`${who}: the log, the announcer and the saved game do not carry the line`, () => {
      assert.equal(after.state.log.length, before.log + 1, "the move's own line only");
      assert.ok(!after.state.log.some((l) => l.includes("Blocked")));
      assert.ok(!after.lives.includes("Blocked!"), after.lives);
      assert.ok(!after.saved.includes("Blocked!"));
    });
    await gone(page);
    const done = (await reacts(page)).at(-1);
    check(`${who}: the bubble is gone by 2 s (after ${Math.round(done.gone - done.at)} ms)`, () => assert.ok(done.gone - done.at >= 1400 && done.gone - done.at <= 2000, `${done.gone - done.at}`));
  }

  // 2. One in any turn, and none under a sheet.
  {
    const { hex, bot } = await rig(page, blockedRig, 0);
    await page.evaluate((hex) => window.__emberisle.getState().pickHex(hex), hex);
    await shown(page);
    await gone(page);
    const n = (await reacts(page)).length;
    // Same turn: that bot now has to discard, which would say "Ouch.".
    await page.evaluate((bot) => {
      const game = window.__emberisle;
      const st = structuredClone(game.getState().state);
      st.players.find((p) => p.id === bot).resources = { timber: 2, clay: 2, wool: 2, grain: 2, ore: 0 };
      st.phase = "discard";
      st.discardNeeded = { [bot]: 4 };
      st.seq++;
      game.setState({ state: st });
      game.getState().runBots();
    }, bot);
    const quiet = await none(page, n);
    const left = await page.evaluate((bot) => window.__emberisle.getState().state.discardNeeded[bot] ?? 0, bot);
    check(`${tag}: a second reaction in the same turn shows nothing`, () => assert.ok(quiet && left === 0, `${quiet} ${left}`));
  }
  {
    const { hex } = await rig(page, blockedRig, 1);
    await page.evaluate(() => window.__emberisle.setState({ howTo: true }));
    await page.getByRole("dialog").first().waitFor();
    const n = (await reacts(page)).length;
    await page.evaluate((hex) => window.__emberisle.getState().pickHex(hex), hex);
    const quiet = await none(page, n);
    const moved = await page.evaluate((hex) => window.__emberisle.getState().state.robberHex === hex, hex);
    check(`${tag}: none while a sheet is open`, () => assert.ok(quiet && moved, `${quiet} ${moved}`));
    await page.evaluate(() => window.__emberisle.setState({ howTo: false }));
    await page.getByRole("dialog").first().waitFor({ state: "detached" });
  }
  {
    const { hex, bot } = await rig(page, blockedRig, 2);
    await page.evaluate((hex) => window.__emberisle.getState().pickHex(hex), hex);
    await shown(page);
    await page.evaluate(() => window.__emberisle.setState({ howTo: true }));
    await gone(page);
    const last = (await reacts(page)).at(-1);
    check(`${tag}: a sheet that opens takes the bubble down at once (after ${Math.round(last.gone - last.at)} ms)`, () => assert.ok(last.seat === bot && last.gone - last.at < 1000, JSON.stringify(last)));
    await page.evaluate(() => window.__emberisle.setState({ howTo: false }));
    await page.getByRole("dialog").first().waitFor({ state: "detached" });
  }

  // 3. The other five lines, each from its own cause.
  const line = async (name, kind, text, setup, move) => {
    const got = await rig(page, setup);
    const n = (await reacts(page)).length;
    const result = await move(got);
    await page.waitForFunction((n) => window.__reacts.length > n, n, { timeout: 5000 }).catch(() => {});
    const last = (await reacts(page)).slice(n).at(-1) ?? {};
    if (kind !== "close") await shot(name);
    check(`${tag}: ${name} shows "${text}" at that bot's seat`, () => {
      assert.ok(result?.ok !== false, `the move was refused: ${JSON.stringify(result?.error)}`);
      assert.deepEqual([last.kind, last.seat, last.text], [kind, got.bot, text]);
    });
    await gone(page);
  };
  await line("a theft from it", "ouch", "Ouch.", (t) => {
    const hex = t.hexOf(5);
    t.build(t.bots[1], t.corner(hex));
    t.st.phase = "robber";
    return { hex: hex.id, bot: t.bots[1].id };
  }, ({ hex }) => page.evaluate((hex) => void window.__emberisle.getState().pickHex(hex), hex));
  await line("its discard on a seven", "ouch", "Ouch.", (t) => {
    t.bots[0].resources = { timber: 2, clay: 2, wool: 2, grain: 2, ore: 0 };
    t.st.phase = "discard";
    t.st.discardNeeded = { [t.bots[0].id]: 4 };
    return { bot: t.bots[0].id };
  }, () => page.evaluate(() => void window.__emberisle.getState().runBots()));
  // You ask, the bot accepts: the offer and its answer land one after the other, as a table ask does.
  await line("a trade with it", "thanks", "Thank you.", (t) => ({ me: t.me.id, bot: t.bots[2].id }), ({ bot }) =>
    page.evaluate((bot) => {
      const { dispatch } = window.__emberisle.getState();
      const asked = dispatch({ type: "offerTrade", to: bot, give: { timber: 1 }, want: { ore: 1 } });
      return asked.ok ? { ok: dispatch({ type: "respondTrade", accept: true }, bot, true).ok } : { ok: false, error: asked.error };
    }, bot));
  await line("the longest path", "path", "Longest path!", (t) => {
    const bot = t.bots[1];
    const edges = t.chain(5);
    for (const e of edges.slice(0, 4)) e.path = bot.id;
    t.st.current = bot.id;
    return { bot: bot.id, edge: edges[4].id };
  }, ({ bot, edge }) => act(page, { type: "buildPath", edgeId: edge }, bot));
  await line("an outpost where it could have built", "spot", "Nice spot.", (t) => {
    const bot = t.bots[0];
    const v = t.corner(t.hexOf(7));
    const [mine, its] = t.st.edges.filter((e) => e.va === v.id || e.vb === v.id);
    mine.path = t.me.id;
    its.path = bot.id;
    return { bot: bot.id, vertex: v.id };
  }, ({ vertex }) => act(page, { type: "buildOutpost", vertexId: vertex }));
  {
    // An outpost on a corner no bot could reach says nothing.
    const { vertex } = await rig(page, (t) => {
      const v = t.corner(t.hexOf(7));
      t.edgeAt(v).path = t.me.id;
      return { vertex: v.id };
    });
    const n = (await reacts(page)).length;
    const result = await act(page, { type: "buildOutpost", vertexId: vertex });
    const quiet = await none(page, n);
    check(`${tag}: an outpost on a corner no bot could build on shows nothing`, () => assert.ok(result.ok && quiet, JSON.stringify(result)));
  }
  await line("a loss with 8 points", "close", "So close.", (t) => {
    // The bot has four strongholds (8 points); you have four and an outpost (9) and found the winning outpost.
    const free = () => {
      for (let i = 0; i < t.st.hexes.length - 1; i++) {
        const v = t.corner(t.hexOf(i));
        if (v) return v;
      }
    };
    for (let i = 0; i < 4; i++) t.build(t.bots[2], free(), "stronghold");
    for (let i = 0; i < 4; i++) t.build(t.me, free(), "stronghold");
    t.build(t.me, free());
    const v = free();
    t.edgeAt(v).path = t.me.id;
    return { bot: t.bots[2].id, vertex: v.id };
  }, ({ vertex }) => act(page, { type: "buildOutpost", vertexId: vertex }));
  await context.close();
};

// An online table: the host applies a person's move and every bot move after it, then sends ONE state, so the page sees
// several actions as one step. `steps` are applied with the game's own rules, with nothing in between reaching the page.
const push = (page, steps) =>
  page.evaluate(async (steps) => {
    const { applyAction } = await import("/src/lib/game/rules.ts");
    const game = window.__emberisle;
    let st = game.getState().state;
    const from = st.log.length;
    for (const [actor, action] of steps) {
      const result = applyAction(st, actor, action);
      if (result.error) return { ok: false, error: `${action.type}: ${result.error}` };
      st = result.state;
    }
    game.setState({ state: st, banner: null });
    return { ok: true, lines: st.log.slice(from) };
  }, steps);

const batched = async () => {
  const tag = "one state for several moves (online)";
  const { context, page } = await open(on.url, 390, 844);
  const one = async (name, expected, setup, steps) => {
    const got = await rig(page, setup);
    const n = (await reacts(page)).length;
    const result = await push(page, steps(got));
    if (expected) await page.waitForFunction((n) => window.__reacts.length > n, n, { timeout: 5000 }).catch(() => {});
    else await none(page, n);
    const said = (await reacts(page)).slice(n).map((r) => [r.kind, r.seat, r.text]);
    check(`${tag}: ${name}`, () => {
      assert.ok(result.ok, `a move was refused: ${result.error}`);
      assert.ok(result.lines.length >= steps(got).length - 1, `the step carries several log lines: ${JSON.stringify(result.lines)}`);
      assert.deepEqual(said, expected ? [[expected[0], got[expected[1]], expected[2]]] : [], JSON.stringify(result.lines));
    });
    if (expected) await gone(page);
  };
  // A bot moves the wayfarer onto a tile it shares with a second bot, then ends its turn. Only the second bot is blocked.
  await one('"Blocked!" comes from the bot that was blocked, never the bot that moved the wayfarer', ["blocked", "other", "Blocked!"], (t) => {
    const hex = t.hexOf(3);
    const [mover, other] = t.bots;
    t.build(mover, t.corner(hex));
    t.build(other, t.corner(hex));
    other.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
    t.st.current = mover.id;
    t.st.phase = "robber";
    return { hex: hex.id, mover: mover.id, other: other.id };
  }, ({ hex, mover }) => [[mover, { type: "moveRobber", hexId: hex, stealFrom: null }], [mover, { type: "endTurn" }]]);
  // The wayfarer goes to an empty tile, and a bot that is not on turn ends the step one card down from a trade it took:
  // it was not robbed, so no "Ouch."; the bot that asked says "Thank you.".
  await one('a bot one card down from a trade, not a theft, says no "Ouch."', ["thanks", "asker", "Thank you."], (t) => {
    const [asker, taker] = t.bots;
    const hex = t.st.hexes.find((h) => h.id !== t.st.robberHex && !t.st.vertices.some((v) => v.building && v.hexes.includes(h.id)));
    t.st.current = asker.id;
    t.st.phase = "robber";
    return { hex: hex.id, asker: asker.id, taker: taker.id };
  }, ({ hex, asker, taker }) => [
    [asker, { type: "moveRobber", hexId: hex, stealFrom: null }],
    [asker, { type: "offerTrade", to: taker, give: { timber: 1 }, want: { ore: 2 } }],
    [taker, { type: "respondTrade", accept: true }],
  ]);
  // A bot's own bank trades and builds change its cards with the wayfarer moved in the same step: still no "Ouch.".
  await one("a bot's own bank trade in a step where the wayfarer moved shows nothing", null, (t) => {
    const [mover] = t.bots;
    const hex = t.st.hexes.find((h) => h.id !== t.st.robberHex);
    mover.resources = { timber: 4, clay: 1, wool: 0, grain: 0, ore: 0 };
    t.st.current = mover.id;
    t.st.phase = "robber";
    return { hex: hex.id, mover: mover.id };
  }, ({ hex, mover }) => [[mover, { type: "moveRobber", hexId: hex, stealFrom: null }], [mover, { type: "bankTrade", give: "timber", want: "ore" }], [mover, { type: "endTurn" }]]);
  // A trade followed by eight more log lines in the same step is still thanked.
  await one('"Thank you." is kept when nine log lines arrive at once', ["thanks", "bot", "Thank you."], (t) => {
    t.me.resources = { timber: 40, clay: 2, wool: 2, grain: 2, ore: 2 };
    return { me: t.me.id, bot: t.bots[2].id };
  }, ({ me, bot }) => [
    [me, { type: "offerTrade", to: bot, give: { timber: 1 }, want: { ore: 1 } }],
    [bot, { type: "respondTrade", accept: true }],
    ...Array.from({ length: 8 }, () => [me, { type: "bankTrade", give: "timber", want: "clay" }]),
  ]);
  // A theft from a bot early in the step, with more moves after it, is still that bot's "Ouch.".
  await one('"Ouch." comes from the bot the log says was robbed', ["ouch", "victim", "Ouch."], (t) => {
    const hex = t.hexOf(5);
    const victim = t.bots[1];
    t.build(victim, t.corner(hex));
    t.me.resources = { timber: 10, clay: 2, wool: 2, grain: 2, ore: 2 };
    t.st.phase = "robber";
    return { hex: hex.id, me: t.me.id, victim: victim.id };
  }, ({ hex, me, victim }) => [[me, { type: "moveRobber", hexId: hex, stealFrom: victim }], [me, { type: "bankTrade", give: "timber", want: "clay" }], [me, { type: "bankTrade", give: "timber", want: "clay" }]]);
  {
    // A seat back after a long gap gets a state whose log shares no line with the one it had: nothing to react to.
    const { hex } = await rig(page, (t) => {
      const hex = t.hexOf(3);
      t.build(t.bots[0], t.corner(hex));
      t.st.log = ["An old line."];
      return { hex: hex.id };
    });
    const n = (await reacts(page)).length;
    await page.evaluate((hex) => {
      const game = window.__emberisle;
      const st = structuredClone(game.getState().state);
      st.robberHex = hex;
      st.seq += 40;
      st.log = Array.from({ length: 200 }, (_, i) => `Line ${i} of a later hour.`);
      game.setState({ state: st, banner: null });
    }, hex);
    const quiet = await none(page, n);
    check(`${tag}: a state with none of the old log's lines shows nothing`, () => assert.ok(quiet));
  }
  await context.close();
};

// The smallest phone: four seats across 320 px, each narrower than a line, and a dock under the strip. A bubble that
// shows, under its seat or standing in for it, covers nothing; a line with no clear room does not show at all.
const small = async () => {
  const tag = "320x568";
  const { context, page } = await open(on.url, 320, 568);
  await rig(page, () => null);
  await page.locator("[data-dock-inspection]").first().waitFor({ state: "attached" });
  let seen = 0;
  for (const i of [0, 1, 2]) {
    for (const kind of ["blocked", "path"]) {
      let bot;
      if (kind === "blocked") {
        const got = await rig(page, blockedRig, i);
        bot = got.bot;
        await page.evaluate((hex) => window.__emberisle.getState().pickHex(hex), got.hex);
      } else {
        const got = await rig(page, (t, i) => {
          const bot = t.bots[i];
          const edges = t.chain(5);
          for (const e of edges.slice(0, 4)) e.path = bot.id;
          t.st.current = bot.id;
          return { bot: bot.id, edge: edges[4].id };
        }, i);
        bot = got.bot;
        await act(page, { type: "buildPath", edgeId: got.edge }, bot);
      }
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const up = await page.evaluate(() => { const el = document.querySelector('[data-testid="bot-react"]'); return !!el && getComputedStyle(el).visibility !== "hidden"; });
      const m = up ? await measure(page, bot) : null;
      if (m) seen++;
      check(`${tag} bot ${i + 1}, ${kind}: a bubble that shows is clear of the Table menu, the other seats, the docks' buttons, the island and the tray`, () => {
        if (!m) return;
        assert.ok(m.menu.right > m.menu.left, "the Table menu was measured");
        assert.ok(!meet(m.bubble, m.menu), `on the Table menu ${JSON.stringify([m.bubble, m.menu])}`);
        for (const other of m.seats) assert.ok(!meet(m.bubble, other), `on another seat ${JSON.stringify([m.bubble, other])}`);
        for (const dock of m.docks) assert.ok(!meet(m.bubble, dock), `on a dock button ${JSON.stringify([m.bubble, dock])}`);
        for (const hexBox of m.land) assert.ok(!meet(m.bubble, hexBox), `on the island ${JSON.stringify([m.bubble, hexBox])}`);
        assert.ok(!meet(m.bubble, m.tray), `on the tray ${JSON.stringify([m.bubble, m.tray])}`);
        assert.ok(m.bubble.left >= 8 && m.bubble.right <= m.wide[0] - 8, JSON.stringify(m.bubble));
      });
      await gone(page);
    }
  }
  console.log(`320x568: ${seen} of 6 lines had clear room and showed`);
  await context.close();
};

// Reduced motion: the bubble appears and goes with no animation, and still lasts its 1.5 s.
const still = async () => {
  const { context, page } = await open(on.url, 390, 844, { reducedMotion: "reduce" });
  const { hex, bot } = await rig(page, blockedRig, 0);
  await page.evaluate((hex) => window.__emberisle.getState().pickHex(hex), hex);
  await shown(page);
  const m = await measure(page, bot);
  await gone(page);
  const last = (await reacts(page)).at(-1);
  check(`reduced motion: no animation, full opacity, gone after ${Math.round(last.gone - last.at)} ms`, () => {
    assert.equal(m.animation[0], "none");
    assert.equal(m.opacity, "1");
    assert.ok(last.gone - last.at >= 1400 && last.gone - last.at <= 2000, `${last.gone - last.at}`);
  });
  await context.close();
};

// A bot's turn on the page's own clock, stepped 10 ms at a time: from the wayfarer in its hand to the next seat's turn.
// The other two bots have built on every tile it can pick and you on none, so its move lands on a bot's tile.
const turn = async (url, given) => {
  const { context, page } = await open(url, 390, 844, { bare: !!given, clock: true });
  // Every timer the page started while it loaded runs out first, on the paused clock, so the timed turn starts with the
  // one timer its own position sets.
  await pauseHealthClock(page);
  const settle = () => page.evaluate(async () => { for (let i = 0; i < 20; i++) await new Promise((done) => { const c = new MessageChannel(); c.port1.onmessage = done; c.port2.postMessage(0); }); });
  for (let i = 0; i < 4; i++) {
    await page.clock.runFor(500);
    await settle();
  }
  await page.evaluate(() => { window.__reacts.length = 0;  });
  if (given) await page.evaluate((given) => window.__emberisle.setState({ state: given, banner: null }), given);
  else {
    await rig(page, (t) => {
      const [mover, a, b] = t.bots;
      t.st.hexes.forEach((hex, i) => {
        const v = t.corner(hex);
        if (v) t.build(i % 2 ? a : b, v);
      });
      t.st.current = mover.id;
      t.st.phase = "robber";
      t.st.dice = [3, 4];
    });
  }
  const position = given ?? (await page.evaluate(() => window.__emberisle.getState().state));
  const mover = position.current;
  let ms = 0;
  // After each step the page is given real time to commit what the step started (React commits on a message channel,
  // which the page's clock does not hold), so the next move's 700 ms starts in the step its state landed in.
  const settled = async (mover) => {
    await settle();
    return page.evaluate((mover) => window.__emberisle.getState().state.current === mover, mover);
  };
  while (ms < 60_000 && (await settled(mover))) {
    await page.clock.runFor(10);
    ms += 10;
  }
  const said = (await reacts(page)).map((r) => r.text);
  const moves = await page.evaluate((from) => window.__emberisle.getState().state.seq - from, position.seq);
  await context.close();
  return { ms, said, moves, position };
};

try {
  for (const [width, height] of [[390, 844], [844, 390]]) await size(width, height);
  await batched();
  await small();
  await still();
  const withBubble = await turn(on.url);
  const asMain = await turn(off.url, withBubble.position);
  console.log(`bot turn: ${withBubble.ms} ms in ${withBubble.moves} moves with the bubble (${withBubble.said.join(" ") || "nothing said"}), ${asMain.ms} ms in ${asMain.moves} moves without`);
  check("a bot reacted during the timed turn, and not in the game without the bubble", () => {
    assert.ok(withBubble.said.length >= 1, JSON.stringify(withBubble.said));
    assert.deepEqual(asMain.said, []);
  });
  check("the bot's turn is as long with the bubble as without it, within 50 ms", () => {
    assert.ok(withBubble.ms >= 700 && withBubble.ms < 60_000, `${withBubble.ms}`);
    assert.equal(withBubble.moves, asMain.moves);
    assert.ok(Math.abs(withBubble.ms - asMain.ms) <= 50, `${withBubble.ms} against ${asMain.ms}`);
  });
  check("no console errors", () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
  await on.vite.close();
  await off.vite.close();
}
console.log(fails.length ? `bot-reactions-prove: ${fails.length} FAILED of ${oks + fails.length}` : `bot-reactions-prove: all ${oks} checks pass`);
process.exit(fails.length ? 1 : 0);
