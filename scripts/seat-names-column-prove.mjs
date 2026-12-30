// #3162: over the sideways column (1180x820, a tablet; 890x626, the opened Duo) a four seat table shows every seat's whole name.
// A real practice game from "Play with bots", touch, in the main phase, with the column on the left and on the right:
// - every seat shows its own name without "(bot)", uncut (scrollWidth is at most clientWidth), at 13 px;
// - the seats are 44 px tall and at least 100 px wide, and meet neither each other, the Table menu button nor the card under them;
// - the Table menu button is at the column's top corner and the island keeps its hole, as before #3162;
// - at 150% text the names are still whole; at 200% the seats run across the top in one row, names whole;
// - the controls are under the seats before the log card's file has arrived too, and do not move when it does;
// - a name of 16 letters shows the short form, uncut; a three seat table keeps its one row of 44 px.
// - online (#3481) four seats and the chat button run across the top, and the board never moves: not when the button's file
//   arrives late, as on a slow connection, and not when the chat opens or closes. Every frame is read, on both sides.
// Zero console errors. Saves test-results/seat-names-column-<size>-<moment>.png. Run: npm run seat-names-column-prove
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const LONG = "Wilhelmina-Marie";
mkdirSync("test-results", { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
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

const read = (page) =>
  page.evaluate(() => {
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const { players } = window.__emberisle.getState().state;
    return {
      over: document.querySelector("[data-head]")?.dataset.head === "column",
      seats: players.map((p) => {
        const card = document.querySelector(`[data-testid="seat-${p.id}"]`);
        const shown = [...card.querySelectorAll('[data-testid="seat-name"]')].filter((el) => el.getClientRects().length && !el.classList.contains("sr-only"));
        const text = (el) => [...el.childNodes].filter((n) => !n.classList?.contains("sr-only")).map((n) => n.textContent).join("");
        return { want: p.name.replace(/ \(bot\)$/, ""), names: shown.map((el) => ({ text: text(el), need: el.scrollWidth, has: el.clientWidth, px: getComputedStyle(el).fontSize })), box: box(card) };
      }),
      menu: box(document.querySelector('[aria-label="Table menu"]')),
      log: box(document.querySelector('[data-testid="gap-log"]')),
      stack: box(document.querySelector("[data-hud-stack]")),
      hole: window.__isle.insets(),
    };
  });

// Two frames in a row with every seat, the menu button and the controls in the same place.
const still = async (page) => {
  await page.evaluate(() => { window.__seatSig = null; });
  await page.waitForFunction(() => {
    const sig = [...document.querySelectorAll('.seat-card, [data-testid="seat-name"], [aria-label="Table menu"], [data-testid="gap-log"], [data-hud-stack]')]
      .map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join(); }).join("|");
    const was = window.__seatSig;
    window.__seatSig = { sig, n: was?.sig === sig ? was.n + 1 : 0 };
    return window.__seatSig.n >= 5;
  }, undefined, { timeout: STEP_MS, polling: "raf" });
};

const text = async (page, percent) => {
  await page.evaluate((percent) => {
    document.documentElement.style.fontSize = `${percent}%`;
    dispatchEvent(new Event("resize"));
  }, percent);
  await still(page);
};

const whole = (m, tag) =>
  check(`${tag}: every seat shows its whole name`, () => {
    for (const s of m.seats) {
      assert.equal(s.names.length, 1, JSON.stringify(s));
      assert.equal(s.names[0].text, s.want);
      assert.ok(s.names[0].need <= s.names[0].has, `${s.want} is cut: ${JSON.stringify(s.names[0])}`);
      assert.equal(s.names[0].px, "13px");
    }
  });

const clear = (m, tag) =>
  check(`${tag}: no seat meets another seat, the menu button or the card under it`, () => {
    assert.ok(m.log, "the log card shows");
    const hit = (a, b, gap) => a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;
    m.seats.forEach((s, i) => {
      assert.ok(Math.abs(s.box.bottom - s.box.top - 44) < 0.5, `${s.want} is 44 px tall ${JSON.stringify(s.box)}`);
      for (const o of [...m.seats.slice(i + 1).map((o) => o.box), m.menu]) assert.ok(!hit(s.box, o, 3), `${s.want} ${JSON.stringify([s.box, o])}`);
      assert.ok(!hit(s.box, m.log, 8), `${s.want} is within 8 px of the log ${JSON.stringify([s.box, m.log])}`);
    });
  });

// `held`: the file with the room over the controls (GapLog.tsx) waits until `arrive` is called, as on a slow connection.
const start = async (width, height, name, held = null) => {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, deviceScaleFactor: 1, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(STEP_MS);
  page.on("console", (m) => m.type() === "error" && errors.push(`${width}x${height}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${width}x${height}: ${e}`));
  await page.addInitScript((name) => {
    localStorage.setItem("emberisle-name", name);
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  }, name);
  if (held) await page.route(/\/GapLog\.tsx/, async (route) => { await held; await route.continue(); });
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state?.phase === "rollOff");
  // Your main phase in that same game, so no bot moves while the page is measured.
  await page.evaluate(() => {
    const game = window.__emberisle;
    const st = structuredClone(game.getState().state);
    st.phase = "main";
    st.rollOff = null;
    st.current = game.getState().localId;
    st.dice = [3, 5];
    st.seq++;
    game.setState({ state: st, banner: null });
  });
  if (!held) await page.getByTestId("gap-log").waitFor();
  await still(page);
  return { context, page };
};

const size = async (width, height) => {
  const tag = `${width}x${height}`;
  const { context, page } = await start(width, height, "Jarrod");
  for (const side of ["left", "right"]) {
    await page.evaluate((side) => window.__emberisle.setState({ controlsSide: side }), side);
    await page.waitForFunction((right) => (document.querySelector("[data-hud-stack]").getBoundingClientRect().left > innerWidth / 2) === right, side === "right");
    await still(page);
    const m = await read(page);
    await page.screenshot({ path: `test-results/seat-names-column-${tag}-${side}.png` });
    const at = `${tag} ${side}`;
    check(`${at}: four seats over the column`, () => assert.ok(m.over && m.seats.length === 4, JSON.stringify(m)));
    whole(m, at);
    clear(m, at);
    check(`${at}: each seat is at least 100 px wide`, () => assert.ok(m.seats.every(({ box }) => box.right - box.left >= 100), JSON.stringify(m.seats.map((s) => s.box))));
    check(`${at}: the menu button and the island's hole stay where they were`, () => {
      const left = side === "left" ? 228 : width - 56;
      assert.deepEqual(m.menu, { left, top: 12, right: left + 44, bottom: 56 });
      assert.deepEqual({ ...m.hole }, side === "left" ? { top: 12, right: 12, bottom: 12, left: 284 } : { top: 12, right: 284, bottom: 12, left: 12 });
    });
  }
  await page.evaluate(() => window.__emberisle.setState({ controlsSide: "left" }));
  await text(page, 150);
  const big = await read(page);
  await page.screenshot({ path: `test-results/seat-names-column-${tag}-150.png` });
  check(`${tag} 150%: the seats are over the column`, () => assert.ok(big.over));
  whole(big, `${tag} 150%`);
  clear(big, `${tag} 150%`);
  await text(page, 200);
  const huge = await read(page);
  await page.screenshot({ path: `test-results/seat-names-column-${tag}-200.png` });
  check(`${tag} 200%: the seats run across the top in one row`, () => assert.ok(!huge.over && new Set(huge.seats.map((s) => Math.round(s.box.top))).size === 1, JSON.stringify(huge.seats)));
  whole(huge, `${tag} 200%`);
  await text(page, 100);

  // A name too long for its seat, then a table of three.
  await page.evaluate((name) => {
    const game = window.__emberisle;
    const st = structuredClone(game.getState().state);
    st.players.find((p) => p.id === game.getState().localId).name = name;
    st.seq++;
    game.setState({ state: st });
  }, LONG);
  await still(page);
  const long = await read(page);
  check(`${tag}: a name of 16 letters shows its short form, uncut`, () => {
    const mine = long.seats.find((s) => s.want === LONG).names;
    assert.ok(mine.length === 1 && mine[0].text === "Wil" && mine[0].need <= mine[0].has, JSON.stringify(mine));
  });
  clear(long, `${tag} a long name`);
  await page.evaluate(() => {
    const game = window.__emberisle;
    const st = structuredClone(game.getState().state);
    st.players.splice(st.players.findIndex((p) => p.id !== game.getState().localId), 1);
    st.seq++;
    game.setState({ state: st });
  });
  await page.waitForFunction(() => document.querySelectorAll(".seat-card").length === 3);
  await still(page);
  const three = await read(page);
  check(`${tag}: three seats keep one row, the log card 12 px under it`, () => {
    assert.ok(three.over && three.seats.every(({ box }) => box.top === 12 && box.bottom === 56), JSON.stringify(three.seats));
    assert.equal(three.log.top, 68);
  });
  await context.close();
};

const late = async (width, height) => {
  const tag = `${width}x${height} before the log card's file`;
  let arrive;
  const { context, page } = await start(width, height, "Jarrod", new Promise((r) => { arrive = r; }));
  // A long error line fills the column to its top, as in reflow-prove, so the controls take all the room they are given.
  await page.evaluate(() => window.__emberisle.setState({ error: "The bank is short of ore. ".repeat(40) }));
  await still(page);
  const before = await read(page);
  await page.screenshot({ path: `test-results/seat-names-column-${width}x${height}-late.png` });
  check(`${tag}: four seats over the column, the log card not there yet`, () => assert.ok(before.over && before.seats.length === 4 && !before.log, JSON.stringify(before)));
  check(`${tag}: the controls are at least 8 px under every seat`, () => {
    for (const s of before.seats) assert.ok(before.stack.top >= s.box.bottom + 8, `${s.want} ${JSON.stringify([s.box, before.stack])}`);
  });
  arrive();
  await page.locator(".hud-above").waitFor({ state: "attached" });
  await still(page);
  const after = await read(page);
  check(`${tag}: nothing moves when it arrives`, () => {
    assert.deepEqual(after.stack, before.stack);
    assert.deepEqual(after.seats.map((s) => s.box), before.seats.map((s) => s.box));
  });
  await context.close();
};

const online = async (width, height) => {
  let arrive;
  const held = new Promise((r) => { arrive = r; });
  const { context, page } = await start(width, height, "Jarrod");
  await page.route(/\/game\/online\.ts/, async (route) => { await held; await route.continue(); });
  // Everything a player sees move with the header: the board's hole, the menu button and the seats, frame by frame.
  await page.evaluate(() => {
    const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round).join(); };
    window.__places = () => JSON.stringify({ hole: Object.values(window.__isle.insets()).join(), menu: box(document.querySelector('[aria-label="Table menu"]')), seats: [...document.querySelectorAll(".hud-header .seat-card")].map(box) });
  });
  const button = page.getByRole("button", { name: "Open chat" });
  for (const side of ["left", "right"]) {
    const tag = `${width}x${height} online, ${side}`;
    await page.evaluate((side) => {
      const { state, localId } = window.__emberisle.getState();
      const seats = state.players.map((p) => ({ id: p.id, name: p.name, color: "#2f6fdb", avatarId: null, ready: true, host: p.id === localId, url: null, bot: p.id !== localId }));
      window.__emberisle.setState({ mode: "online", code: "K7QP", seats, seatId: localId, net: { act: () => true, close: () => {} }, controlsSide: side });
    }, side);
    await still(page);
    const first = await page.evaluate(() => window.__places());
    await page.evaluate(() => {
      window.__placed = new Set();
      const run = (window.__watch = {});
      const look = () => {
        if (window.__watch !== run) return;
        window.__placed.add(window.__places());
        requestAnimationFrame(look);
      };
      look();
    });
    const same = async (what) => {
      await still(page);
      const seen = await page.evaluate(() => [...window.__placed]);
      check(`${tag}: nothing moves when ${what}`, () => assert.deepEqual(seen, [first]));
    };
    if (side === "left") {
      assert.equal(await button.count(), 0, "the chat button's file is held");
      arrive();
      await button.waitFor();
      await same("the chat button arrives");
    }
    check(`${tag}: the seats run across the top`, () => assert.equal(JSON.parse(first).hole.split(",")[0], "68"));
    await button.click();
    await page.getByTestId("chat-sheet").waitFor();
    await same("the chat opens");
    await page.getByRole("button", { name: "Close chat" }).click();
    await button.waitFor();
    await same("the chat closes");
  }
  // Larger text: the room is still the button's own 44 px, level with the menu button, open or closed.
  await page.evaluate(() => { window.__watch = null; });
  for (const percent of [150, 200]) {
    await text(page, percent);
    const row = () => page.evaluate(() => {
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); };
      return { room: box(document.querySelector("[data-chat-slot]")), menu: box(document.querySelector('[aria-label="Table menu"]')), hole: { ...window.__isle.insets() } };
    });
    const shut = await row();
    const chat = await button.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); });
    check(`${width}x${height} online, ${percent}% text: the chat button fills its room, level with the menu button`, () => {
      assert.deepEqual(chat, shut.room);
      assert.deepEqual([chat[1], chat[2], chat[3]], [shut.menu[1], 44, 44]);
    });
    await button.click();
    await page.getByTestId("chat-sheet").waitFor();
    await still(page);
    const open = await row();
    check(`${width}x${height} online, ${percent}% text: nothing moves when the chat opens`, () => assert.deepEqual(open, shut));
    await page.getByRole("button", { name: "Close chat" }).click();
    await button.waitFor();
    await still(page);
  }
  await context.close();
};

try {
  for (const [width, height] of [[1180, 820], [890, 626]]) await online(width, height);
  for (const [width, height] of [[1180, 820], [890, 626]]) await late(width, height);
  for (const [width, height] of [[1180, 820], [890, 626]]) await size(width, height);
  check("no console errors", () => assert.deepEqual(errors, []));
} finally {
  await browser.close();
  await vite.close();
}
console.log(`seat-names-column-prove: ${oks} ok, ${fails.length} FAIL`);
process.exit(fails.length ? 1 : 0);
