// #2929: on a sideways screen with room for the log card over the controls (890x626, the iPhone Duo's inner screen), the card
// still tells the player something at large text. A practice game, your main phase, a long seat name, at 100%, 150% and 200%:
// - the card shows, with See all at least 44x44 px;
// - the newest log line is wholly inside the card's list and the screen, for a short line and for the bank-short line the rules write, and the proof prints that line;
// - the card ends above the controls, and a new turn's lines move neither the card nor End turn nor the hand, and the line stays whole on a bot's turn;
// - zero console errors.
// #2996: a 768x1024 mouse window, another seat's turn, the numbers strip in the tray's top line, at 100%, 125%, 150% and 200%: the
// newest-event line stays inside the tray for a name of 16 wide letters, and a line that fits beside NAME's status is whole. With one
// settlement on the board, a line that has to be cut runs right up to the numbers strip, with no empty space left between them.
// Run: npm run gap-log-text-prove. Port from VITE_PORT, default 8478. Screenshots to test-results/gap-log-text-*.png.
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8478;
const STEP_MS = 120_000;
const NAME = "Wilhelmina-Marie"; // 16 characters, the longest a seat may have
const SHORT = `${NAME} lays a path.`;
// produce() when every resource is short: RESOURCE_LABEL, lower case, joined by " and ". Not the internal keys.
const LONG = "The bank is short of wood and brick and sheep and wheat and stone; nobody gathers it.";
mkdirSync("test-results", { recursive: true });

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

let oks = 0;
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(detail)}`);
  if (ok) oks++;
  else fails.push(name);
};

const read = (page) =>
  page.evaluate(() => {
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), h: Math.round(r.height), w: Math.round(r.width) }; };
    const card = document.querySelector('[data-testid="gap-log"]');
    const lines = card?.querySelectorAll(".gap-lines p");
    const newestEl = lines?.[lines.length - 1];
    const end = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "End turn");
    return {
      card: box(card),
      list: box(card?.querySelector(".gap-lines")),
      newest: box(newestEl),
      line: newestEl?.textContent ?? "",
      all: box(card?.querySelector('[data-testid="gap-log-all"]')),
      stack: box(document.querySelector("[data-hud-stack]")),
      end: box(end),
      hand: box(document.querySelector('[data-testid="hand-dock"]')),
      h: innerHeight,
    };
  });

// The newest line is the last one written; wait until the card shows it and two frames agree.
const say = async (page, texts) => {
  await page.evaluate((texts) => {
    const g = window.__emberisle;
    g.setState({ gameLog: [...g.getState().gameLog, ...texts.map((text) => ({ text, at: Date.now() }))] });
  }, texts);
  await page.waitForFunction(
    (last) => {
      const p = [...document.querySelectorAll('[data-testid="gap-log"] .gap-lines p')].at(-1);
      if (p?.textContent !== last) return false;
      const sig = [...document.querySelectorAll('[data-testid="gap-log"], [data-testid="gap-log"] *, [data-hud-stack] button')]
        .map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.top)},${Math.round(r.height)}`; }).join("|");
      const w = window.__gapSig;
      window.__gapSig = { sig, n: w && w.sig === sig ? w.n + 1 : 0 };
      return window.__gapSig.n >= 2;
    },
    texts.at(-1),
    { timeout: STEP_MS, polling: "raf" },
  );
};

try {
  for (const scale of [1, 1.5, 2]) {
    const tag = `890x626@${scale * 100}%`;
    const context = await browser.newContext({ viewport: { width: 890, height: 626 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_MS);
    const errors = [];
    page.on("console", (e) => e.type() === "error" && errors.push(e.text()));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((name) => {
      localStorage.setItem("emberisle-name", name);
      localStorage.setItem("emberisle-first-game-coach", '"done"');
    }, NAME);
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => !!window.__emberisle);
    await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    await page.evaluate(async (name) => {
      const game = window.__emberisle;
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261223, humans: [{ name }], bots: 3 });
      st.players[0].resources = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
      st.phase = "main";
      st.rollOff = null;
      st.current = st.players[0].id;
      st.seq++;
      game.setState({ state: st, localId: st.players[0].id, mode: "ai", runBots: () => {}, spectator: false, buildMode: "none", banner: null, error: null, menuFor: null, gameLog: [] });
    }, NAME);
    await page.getByTestId("gap-log").waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'), undefined, { timeout: STEP_MS });

    let first;
    for (const [moment, texts] of [
      ["short", [`${NAME}'s turn.`, `${NAME} rolled 8!`, SHORT]],
      ["long", ["Tide's turn.", "Tide rolled 6!", LONG]],
    ]) {
      await say(page, texts);
      const m = await read(page);
      await page.screenshot({ path: `test-results/gap-log-text-${scale * 100}-${moment}.png` });
      const { card, list, newest, all, stack, end, hand } = m;
      check(`${tag} ${moment}: See all is at least 44x44 px inside the card`, all.w >= 44 && all.h >= 44 && all.top >= card.top && all.bottom <= card.bottom, { all, card });
      check(`${tag} ${moment}: the newest line is wholly inside the card's list`, newest.h >= 20 && newest.top >= list.top && newest.bottom <= list.bottom && list.bottom <= card.bottom && newest.left >= list.left && newest.right <= list.right, { newest, list, line: m.line });
      check(`${tag} ${moment}: the newest line is the one just written`, m.line === texts.at(-1), { line: m.line });
      check(`${tag} ${moment}: the card ends above the controls, End turn and the hand on screen`, card.bottom <= stack.top && end.bottom <= m.h && hand.bottom <= m.h, { card, stack, end, hand });
      if (first) check(`${tag} ${moment}: a new turn moves neither the card, End turn nor the hand`, JSON.stringify([card, end, hand]) === JSON.stringify([first.card, first.end, first.hand]), { card, end, hand });
      else first = m;
    }
    // The turn itself passes to a bot, as End turn would hand it on. (At 150% and 200% the hand sits 10 to 20 px lower then, as before #2929.)
    await page.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      st.current = st.players[1].id;
      st.seq++;
      g.setState({ state: st });
    });
    await say(page, [`${NAME} builds a path.`]);
    const bot = await read(page);
    await page.screenshot({ path: `test-results/gap-log-text-${scale * 100}-bot.png` });
    check(`${tag} a bot's turn: the newest line stays whole and the card ends above the controls`, bot.newest.top >= bot.list.top && bot.newest.bottom <= bot.list.bottom && bot.card.bottom <= bot.stack.top, { card: bot.card, hand: bot.hand, newest: bot.newest, list: bot.list });
    check(`${tag}: no console errors`, errors.length === 0, errors);
    await context.close();
  }
  // #2944: the control column's seat-numbers row was sized in rem, so at large text the hand moved up in your main phase. With a
  // 20 px bottom inset, its top is the same in your main phase, your Roll and a bot's turn; the card shows at 890x626; and the
  // numbers stay inside their row.
  for (const [width, height] of [[890, 626], [1024, 768], [1180, 820]]) {
    const size = `${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_MS);
    await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 0, bottom: 20, left: 0 } });
    const errors = [];
    page.on("console", (e) => e.type() === "error" && errors.push(e.text()));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript((name) => {
      localStorage.setItem("emberisle-name", name);
      localStorage.setItem("emberisle-first-game-coach", '"done"');
    }, NAME);
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => !!window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    await page.evaluate(async (name) => {
      const game = window.__emberisle;
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 20261223, humans: [{ name }], bots: 3 });
      st.players[0].resources = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
      st.rollOff = null;
      // Three strongholds, so the row has chips with several goods in it.
      const paying = new Set(st.hexes.filter((h) => h.pip != null && h.terrain !== "waste").map((h) => h.id));
      for (const v of st.vertices.filter((v) => v.hexes.filter((id) => paying.has(id)).length === 3).filter((_, i) => i % 7 === 0).slice(0, 3)) v.building = { playerId: st.players[0].id, kind: "stronghold" };
      game.setState({ localId: st.players[0].id, mode: "ai", runBots: () => {}, spectator: false, buildMode: "none", banner: null, error: null, menuFor: null, gameLog: [] });
      window.__st = st;
    }, NAME);
    for (const scale of [1, 1.5, 2]) {
      const tag = `${size}@${scale * 100}% inset 20`;
      await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
      const tops = {};
      for (const [moment, seat, phase] of [["main", 0, "main"], ["roll", 0, "roll"], ["bot", 1, "roll"]]) {
        await page.evaluate(([seat, phase]) => {
          const st = structuredClone(window.__st);
          st.current = st.players[seat].id;
          st.phase = phase;
          st.dice = null;
          st.seq = window.__seq = (window.__seq ?? st.seq) + 1;
          window.__emberisle.setState({ state: st, gameLog: [] });
          window.__gapSig = null;
        }, [seat, phase]);
        await page.getByTestId("my-numbers").waitFor();
        await page.waitForFunction(() => {
          if (document.querySelector('[data-testid="resource-flash"]')) return false;
          const sig = [...document.querySelectorAll('[data-hud-stack] *, [data-testid="gap-log"]')]
            .map((e) => { const r = e.getBoundingClientRect(); return `${Math.round(r.top)},${Math.round(r.height)}`; }).join("|");
          const w = window.__gapSig;
          window.__gapSig = { sig, n: w && w.sig === sig ? w.n + 1 : 0 };
          return window.__gapSig.n >= 2;
        }, undefined, { timeout: STEP_MS, polling: "raf" });
        const m = await page.evaluate(() => {
          const r = (e) => e.getBoundingClientRect();
          const row = document.querySelector(".tray-numbers");
          const inside = [...row.querySelectorAll(".my-numbers, .my-number, .my-number > *")];
          const card = document.querySelector('[data-testid="gap-log"]');
          return {
            hand: Math.round(r(document.querySelector('[data-testid="hand-dock"]')).top),
            card: !!card && r(card).height > 0,
            row: [Math.round(r(row).top), Math.round(r(row).bottom)],
            spill: inside.filter((e) => r(e).top < r(row).top - 0.5 || r(e).bottom > r(row).bottom + 0.5).length,
            chips: inside.length,
          };
        });
        await page.screenshot({ path: `test-results/gap-log-text-${size}-${scale * 100}-inset-${moment}.png` });
        tops[moment] = m.hand;
        check(`${tag} ${moment}: the seat's numbers stay inside their row`, m.chips > 3 && m.spill === 0, m);
        if (width === 890) check(`${tag} ${moment}: the card shows`, m.card, m);
      }
      check(`${tag}: the hand is in one place in your main phase, your Roll and a bot's turn`, tops.main === tops.roll && tops.roll === tops.bot, tops);
    }
    check(`${size} inset 20: no console errors`, errors.length === 0, errors);
    await context.close();
  }
  // #2996: the upright mouse window. The strip shares the tray's top line with the status and the newest event.
  {
    const size = "768x1024 mouse";
    const WIDE = "W".repeat(16);
    const context = await browser.newContext({ viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(STEP_MS);
    const errors = [];
    page.on("console", (e) => e.type() === "error" && errors.push(e.text()));
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => !!window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    for (const scale of [1, 1.25, 1.5, 2]) {
      await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
      for (const [name, phase, text] of [
        [WIDE, "main", `${WIDE} rolled 8!`],
        [WIDE, "robber", "Tide rolled 6!"],
        [WIDE, "robber", `${WIDE} moves the wayfarer — no goods change hands.`],
        [NAME, "main", `${NAME} rolled 8!`],
        ["Tide", "roll", "Tide moves the wayfarer — no goods change hands."],
      ]) {
        const holds = name === "Tide" ? 1 : 3;
        const tag = `${size}@${scale * 100}% ${name === WIDE ? "wide name" : name === NAME ? "long name" : "short name"}, ${phase}, "${text.replace(WIDE, "W…")}"`;
        await page.evaluate(async ([name, phase, text, holds]) => {
          const { createGame } = await import("/src/lib/game/board.ts");
          const st = createGame({ seed: 20261223, humans: [{ name: "Ember" }], bots: 3 });
          const paying = new Set(st.hexes.filter((h) => h.pip != null && h.terrain !== "waste").map((h) => h.id));
          for (const v of st.vertices.filter((v) => v.hexes.filter((id) => paying.has(id)).length === 3).filter((_, i) => i % 7 === 0).slice(0, holds)) v.building = { playerId: st.players[0].id, kind: "stronghold" };
          st.players[1].name = name;
          st.current = st.players[1].id;
          st.phase = phase;
          st.rollOff = null;
          st.dice = [3, 5];
          st.seq = window.__seq = (window.__seq ?? st.seq) + 1;
          window.__emberisle.setState({ runBots: () => {}, state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null, gameLog: [{ text, at: Date.now() }] });
        }, [name, phase, text, holds]);
        await page.waitForFunction(([name, text]) => document.querySelector('[data-testid="log-line"]')?.textContent.trim() === text
          && document.querySelector('[data-testid="turn-banner"]')?.textContent.includes(name) && document.querySelector(".tray-top > .my-numbers"), [name, text]);
        const m = await page.evaluate(() => {
          const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left * 10) / 10, Math.round(b.right * 10) / 10]; };
          const line = document.querySelector('[data-testid="log-line"]');
          const stack = document.querySelector("[data-hud-stack]");
          // scrollWidth is rounded, and a line cut by a tenth of a pixel already ends in an ellipsis.
          const text = document.createRange();
          text.selectNodeContents(line);
          return { line: r(line), numbers: r(document.querySelector(".tray-top > .my-numbers")), status: r(document.querySelector('[data-testid="turn-banner"]')),
            inner: r(stack)[1] - parseFloat(getComputedStyle(stack).paddingRight), h: line.getBoundingClientRect().height, whole: text.getBoundingClientRect().width <= line.getBoundingClientRect().width };
        });
        await page.screenshot({ path: `test-results/gap-log-text-mouse-${scale * 100}-${name === WIDE ? "wide" : name === NAME ? "long" : "tide"}-${phase}-${text.startsWith("Tide") ? "short" : "own"}.png` });
        check(`${tag}: the newest-event line is inside the tray, after the numbers`, m.line[1] <= m.inner + 0.5 && m.line[0] >= m.numbers[1] && m.numbers[0] >= m.status[1], m);
        check(`${tag}: the newest-event line shows, at least 144 px wide`, m.h >= 16 && m.line[1] - m.line[0] >= 143.5, m);
        if (holds === 1) check(`${tag}: a cut line leaves no empty space beside the numbers`, m.whole || m.line[0] - m.numbers[1] <= 12 * scale + 1, m);
        if (scale > 1 && (name === NAME || text.startsWith("Tide rolled"))) check(`${tag}: the newest-event line is whole`, m.whole, m);
      }
    }
    check(`${size}: no console errors`, errors.length === 0, errors);
    await context.close();
  }
} finally {
  await browser.close();
  await vite.close();
}
console.log(`gap-log-text-prove: ${oks} ok, ${fails.length} FAIL`);
process.exit(fails.length ? 1 : 0);
