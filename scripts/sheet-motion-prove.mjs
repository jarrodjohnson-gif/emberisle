// #3331 (docs/design/sheets-home.md, "Motion"): the sheets share one open and one close. On an iPhone upright (390x844) and
// sideways (844x390), and on the open iPhone Duo (890x626), by touch, for Build, Trade, Fortunes, Costs, How to play, Game log, a seat's sheet, the Table menu
// and a counter-offer:
// 1. 60 ms in, the sheet is part way: opacity between 0 and 1, and up to 16 px low. Its backdrop fades and never moves.
// 2. By 220 ms the motion is over, and 400 ms after it came the sheet is at rest and stays there.
// 3. Close takes the sheet off the page at once. A copy sinks and fades for 150 ms, takes no press and no focus, looks the same, and
//    stands where the sheet stood, and carries no id, role, label or test id. 400 ms after Close nothing of it is left.
// 4. With reduced motion the sheet is at rest in its first frame, and Close leaves nothing behind.
// 5. Focus is inside the sheet within one frame, and back outside it when the close starts.
// 6. A sheet opened during a close, the same one included, stands alone at once, and its backdrop does not flash the island.
// 7. A sheet closed while it still rises sinks from where it is.
// 8. Sound takes the Table menu's place without a second rise, and sinks as the menu does.
// The moments inside a motion are read by setting the animation's own clock, so a slow machine reads the same values.
// Run: npm run sheet-motion-prove   (-- --engine webkit: the same in Safari's engine; -- --size 390x844: one size of the three)
import assert from "node:assert/strict";
import { chromium, webkit } from "./proof-browser.mjs";
import { sheetAtRest } from "./sheet-at-rest.mjs";
import { createServer } from "vite";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const ENGINE = arg("--engine") ?? "chromium";
assert.ok(["chromium", "webkit"].includes(ENGINE), `--engine ${ENGINE}: chromium or webkit`);
const SIZES = [
  { tag: "390x844", width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { tag: "844x390", width: 844, height: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  // Three seats fit over the control column here, and the Table menu with them.
  { tag: "890x626", width: 890, height: 626, seats: 3, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
].filter((v) => !arg("--size") || v.tag === arg("--size"));
assert.ok(SIZES.length, `--size ${arg("--size")}: 390x844 or 844x390`);
const PORT = Number(process.env.VITE_PORT) || 8531;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await (ENGINE === "webkit" ? webkit.launch() : chromium.launch({ paintBoard: false }));
const errors = [];
let code = 0;

// An online table on your turn, with goods and Fortunes to spend. The seats are people, so no bot moves under the proof, and
// on the phones there are five, so each one shows its number.
const table = async (count) => {
  const { createAnyGame } = await import("/src/lib/game/expanded.ts");
  const st = createAnyGame({ seed: 20261227, humans: ["Ember", "Tide", "Pine", "Dune", "Moss"].slice(0, count).map((name) => ({ name })), bots: 0 });
  st.players.forEach((p) => {
    p.resources = { timber: 4, clay: 3, wool: 3, grain: 2, ore: 2 };
    p.hidden = { knight: 1, road: 1, plenty: 1, monopoly: 1, vp: 0 };
  });
  Object.assign(st, { phase: "main", rollOff: null, current: "p0", dice: [3, 5], turn: 5, seq: 20 });
  const seats = st.players.map((p, i) => ({ id: `s${i}`, pid: p.id, name: p.name, color: p.color, ready: true, connected: true, bot: false }));
  window.__emberisle.setState({
    screen: "play", mode: "online", code: "K7QP", seatId: "s0", localId: "p0", spectator: false, isHost: true, state: st, seats,
    net: { say() {}, act: () => true, close() {}, ttt() {}, answerTurnExtension() {} },
    legal: { outpost: [], path: [], stronghold: [], wayfarer: [] }, banner: null, error: null, unread: 0, chatDraft: "", chat: [],
    gameLog: Array.from({ length: 40 }, (_, i) => ({ at: Date.now() - 90000 + i * 500, text: `Tide rolled ${(i % 11) + 2}!` })),
  });
};
const askTable = () =>
  window.__emberisle.setState((s) => ({
    state: { ...s.state, current: "p1", seq: s.state.seq + 1 },
    offer: { tradeId: "t1", from: "p1", fromName: "Tide", give: { wool: 2 }, want: { ore: 1 }, until: null, counter: true }, declined: [],
  }));

// In the page: what a sheet looks like at one moment, and a watch that reads it the moment it is put on the page.
const tools = () => {
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // The sheet's backdrop is its full-screen parent, if it has one.
  const washOf = (sheet) => {
    const up = sheet.parentElement;
    return up?.matches(".build-wash, .help-wash, .bg-black\\/15") ? up : null;
  };
  const look = (sheet, wash) => {
    const own = getComputedStyle(sheet);
    const back = wash && getComputedStyle(wash);
    return {
      seen: Number(own.opacity) * (back ? Number(back.opacity) : 1),
      low: own.transform === "none" ? 0 : new DOMMatrix(own.transform).m42,
      wash: back ? Number(back.opacity) : null,
      washMoves: !!back && back.transform !== "none",
    };
  };
  const motions = (sheet, wash) => [sheet, wash].flatMap((el) => el?.getAnimations() ?? []).filter((a) => a.playState !== "finished");
  const at = (sheet, wash, all, ms) => {
    for (const a of all) a.currentTime = ms;
    return look(sheet, wash);
  };
  const read = (sheet, wash, end) => {
    const all = motions(sheet, wash);
    for (const a of all) a.pause();
    const out = {
      props: [...new Set(all.flatMap((a) => a.effect.getKeyframes().flatMap((k) => Object.keys(k))))].filter((k) => !["offset", "computedOffset", "easing", "composite"].includes(k)),
      times: all.map((a) => a.effect.getTiming().duration),
      start: at(sheet, wash, all, 0),
      mid: at(sheet, wash, all, 60),
      end: at(sheet, wash, all, end - 0.01),
    };
    for (const a of all) {
      a.currentTime = 0;
      a.play();
    }
    return out;
  };
  // How each part of a sheet is drawn, to compare the copy with the sheet it stands for.
  const drawn = (root) =>
    [root, ...root.querySelectorAll("*")].map((el) => {
      const s = getComputedStyle(el);
      return [el.localName, el.offsetWidth, el.offsetHeight, s.fontSize, s.fontWeight, s.color, s.backgroundColor, s.boxShadow, s.borderRadius, s.display, s.visibility, el.value ?? ""].join(" ");
    });
  // Which of the page's layers it stands on: a box around it may rise only while its sheet is open.
  const layers = (el) => {
    const out = [];
    for (let up = el; up; up = up.parentElement) out.push(getComputedStyle(up).zIndex);
    return out.join(" ");
  };
  const differs = (was, now) => now.flatMap((n, i) => (n === was[i] ? [] : [`${was[i]} became ${n}`])).slice(0, 4);
  // The Table menu has no Close of its own: its button closes it.
  const closeOf = (sheet) => sheet.querySelector('button[aria-label="Close"]') ?? document.querySelector('button[aria-controls="table-menu"]');
  const copies = () => [...document.querySelectorAll("[data-sheet-leaving]")];
  // What `then` returns in the moment `sheet` leaves the page, before any frame is drawn.
  const leaves = (sheet, then) =>
    new Promise((done) => {
      const see = new MutationObserver(() => {
        if (sheet.isConnected) return;
        see.disconnect();
        done(then());
      });
      see.observe(document, { childList: true, subtree: true });
    });
  const T = {
    // Resolves 400 ms after the sheet came, with every reading.
    watch(sel) {
      window.__came = new Promise((done) => {
        const see = new MutationObserver(async () => {
          const sheet = document.querySelector(sel);
          if (!sheet) return;
          see.disconnect();
          const wash = washOf(sheet), open = read(sheet, wash, 220);
          await frame();
          await frame();
          const focus = sheet.contains(document.activeElement);
          await wait(400);
          // A machine that draws under 5 frames a second is given the frames it still owes the 220 ms.
          await Promise.race([Promise.all(motions(sheet, wash).map((a) => a.finished)), wait(5000)]);
          const rest = { ...look(sheet, wash), moving: motions(sheet, wash).length, box: sheet.getBoundingClientRect().top };
          await wait(60);
          done({ ...open, hasWash: !!wash, focus, rest, still: sheet.getBoundingClientRect().top === rest.box });
        });
        see.observe(document, { childList: true, subtree: true });
      });
    },
    // Resolves as Sound is put in the menu's panel, with what moves then.
    watchSound(sel) {
      window.__sound = new Promise((done) => {
        const panel = document.querySelector(sel);
        const see = new MutationObserver(() => {
          if (!panel.querySelector('[data-testid="sound-back"]')) return;
          see.disconnect();
          done({ same: panel.isConnected, moving: motions(panel, null).length, copies: copies().length });
        });
        see.observe(document, { childList: true, subtree: true });
      });
    },
    // Takes the reading at the tap on Close, in the same task, and again 400 ms later.
    watchClose(sel) {
      window.__left = new Promise((done) => {
        const sheet = document.querySelector(sel), wash = washOf(sheet), r = sheet.getBoundingClientRect();
        const was = drawn(wash ?? sheet), stood = layers(wash ?? sheet);
        const see = new MutationObserver(async () => {
          if (sheet.isConnected) return;
          see.disconnect();
          const all = copies(), copy = all[0], out = { gone: !document.querySelector(sel), copies: all.length };
          if (copy) {
            const inner = wash ? copy.firstElementChild : copy;
            out.motion = read(inner, wash && copy, 150);
            out.names = [copy, ...copy.querySelectorAll("*")].flatMap((el) => ["id", "role", "data-testid", "aria-labelledby"].filter((n) => el.hasAttribute(n)));
            out.changed = differs(was, drawn(copy));
            out.layers = [stood, layers(copy)];
            // Its motion is back at its first moment, where it is at rest.
            const now = inner.getBoundingClientRect();
            out.off = ["left", "top", "width", "height"].filter((k) => Math.abs(now[k] - r[k]) > 0.5).map((k) => `${k} ${r[k]} became ${now[k]}`);
            out.inert = copy.inert && copy.ariaHidden === "true";
            const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            out.pressed = copy.contains(under);
          }
          await frame();
          const f = document.activeElement;
          out.focus = f?.getAttribute("aria-label") || f?.textContent.trim().slice(0, 40) || f?.tagName;
          out.focusOut = !!f && f !== document.body && !f.closest("[data-sheet-leaving]");
          await wait(400);
          done({ ...out, after: copies().length, back: !!document.querySelector(sel) });
        });
        see.observe(document, { childList: true, subtree: true });
      });
    },
    // Close, then the next sheet's button while the first still sinks.
    async reopen(sel, openSel, nextSel) {
      const next = document.querySelector(openSel);
      const first = document.querySelector(sel);
      // At 200% text, where a sheet's own type rules show, the copy still looks like the sheet.
      document.documentElement.style.fontSize = "200%";
      const was = drawn(washOf(first) ?? first);
      let changed = [];
      const came = new Promise((done) => {
        const see = new MutationObserver(() => {
          const sheet = document.querySelector(nextSel);
          if (!sheet) return;
          see.disconnect();
          const wash = washOf(sheet), all = motions(sheet, wash);
          done({ copies: copies().length, sheets: document.querySelectorAll(nextSel).length, wash: !!wash, start: at(sheet, wash, all, 0) });
        });
        see.observe(document, { childList: true, subtree: true });
      });
      const left = leaves(first, () => {
        const sinking = copies().length;
        if (sinking) changed = differs(was, drawn(copies()[0]));
        document.documentElement.style.fontSize = "";
        next.click();
        return sinking;
      });
      closeOf(first).click();
      const out = { sinking: await left, changed, ...(await came) };
      await wait(400);
      return { ...out, later: copies().length + document.querySelectorAll(nextSel).length };
    },
    // Close at 60 ms of the open.
    async cutShort(sel, openSel) {
      // Stopped at 60 ms as it is put on the page, before a slow machine's next frame can end the motion.
      const came = new Promise((done) => {
        const see = new MutationObserver(() => {
          const sheet = document.querySelector(sel);
          if (!sheet) return;
          see.disconnect();
          const wash = washOf(sheet), all = motions(sheet, wash);
          for (const a of all) a.pause();
          done({ sheet, wash, open: at(sheet, wash, all, 60) });
        });
        see.observe(document, { childList: true, subtree: true });
      });
      document.querySelector(openSel).click();
      const { sheet, wash, open } = await came;
      const left = leaves(sheet, () => {
        const copy = copies()[0];
        return copy && read(wash ? copy.firstElementChild : copy, wash && copy, 150);
      });
      closeOf(sheet).click();
      const close = await left;
      await wait(400);
      return { open, close, after: copies().length };
    },
  };
  window.__sheets = T;
};

const MENU = '[data-testid="table-menu"]', MENU_BUTTON = 'button[aria-controls="table-menu"]';
const BUILD = '[data-testid="build-list"]', BUILD_BUTTON = '[data-testid="build-open"]';

async function run(v, still) {
  const tag = `${ENGINE} ${v.tag}${still ? " reduced motion" : ""}`;
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, isMobile: true, hasTouch: true, reducedMotion: still ? "reduce" : "no-preference" });
  const page = await ctx.newPage();
  // Playwright can give only Chromium an iPhone's notch and home bar.
  if (ENGINE === "chromium") await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
  // No host runs here, so the title's check of the default host is refused; drop only that socket's error.
  page.on("console", (m) => m.type() === "error" && !/WebSocket connection to 'ws:\/\/127\.0\.0\.1:8787\/' failed/.test(m.text()) && errors.push(`${tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle);
  await page.evaluate(tools);
  await page.evaluate(table, v.seats ?? 5);
  // The game fetches the sheets while it is idle. Wait for that here, so each tap opens its sheet as it does in a game.
  await page.evaluate(async () => {
    const c = await import("/src/components/game/chunks.ts");
    await Promise.all([c.sheets, c.buildList, c.playerMenu, c.tradeToast, c.waitedGoods, c.tableMenuPanel, c.soundSheet].map((chunk) => chunk.prefetch()));
  });

  const menu = page.locator(MENU_BUTTON);
  const row = (name) => async () => {
    await menu.tap();
    return page.locator("#table-menu").getByRole("button", { name, exact: true });
  };
  const on = (sel) => async () => page.locator(sel).first();
  const SHEETS = [
    ["Build", BUILD, on(BUILD_BUTTON), BUILD_BUTTON],
    ["Trade", '[data-testid="trade-panel"]', async () => page.getByRole("button", { name: "Trade", exact: true })],
    ["Fortunes", '[data-testid="fortune-tray"]', on('[data-testid="fortunes-button"]'), '[data-testid="fortunes-button"]'],
    ["Costs", '[data-testid="cost-card"]', row("Costs")],
    ["How to play", '[aria-labelledby="howto-title"] > div', row("How to play")],
    ["Game log", '[data-testid="game-log"]', row("Game log")],
    ["Seat", '[data-testid="player-menu"]', async () => page.locator("header button").filter({ hasText: "Tide" }).first()],
    ["Table menu", MENU, on(MENU_BUTTON), MENU_BUTTON],
    ["Counter", '[data-testid="counter-panel"]', on('[data-testid="trade-counter"]'), '[data-testid="trade-counter"]'],
  ];
  const shut = async (sel) => {
    const own = page.locator(sel).getByRole("button", { name: "Close", exact: true });
    await ((await own.count()) ? own : menu).tap();
  };
  for (const [name, sel, opener, again] of SHEETS) {
    const say = `${tag}: ${name}`;
    if (name === "Counter") await page.evaluate(askTable);
    const button = await opener();
    await button.waitFor();
    await page.evaluate((s) => window.__sheets.watch(s), sel);
    await button.tap();
    const came = await page.evaluate(() => window.__came);
    assert.equal(came.focus, true, `${say}: focus is inside within one frame`);
    assert.deepEqual([came.rest.seen, came.rest.low, came.rest.moving, came.still], [1, 0, 0, true], `${say}: at rest 400 ms after it came: ${JSON.stringify(came.rest)}`);
    if (still) {
      assert.deepEqual([came.times.length, came.start.seen, came.start.low], [0, 1, 0], `${say}: at rest in its first frame: ${JSON.stringify(came)}`);
    } else {
      assert.ok(came.mid.seen > 0 && came.mid.seen < 1, `${say}: 60 ms in, its opacity is ${came.mid.seen}`);
      assert.ok(came.mid.low > 0 && came.mid.low < 16, `${say}: 60 ms in, it is ${came.mid.low} px low`);
      assert.deepEqual([came.start.seen, came.start.low], [0, 16], `${say}: it starts unseen and 16 px low`);
      assert.ok(came.end.seen > 0.999 && came.end.low < 0.01, `${say}: at rest by 220 ms: ${JSON.stringify(came.end)}`);
      assert.deepEqual(came.props.sort(), ["opacity", "transform"], `${say}: only opacity and transform move`);
      assert.ok(came.times.every((t) => t === 220), `${say}: opens in 220 ms, not ${came.times}`);
      if (came.hasWash) assert.ok(came.mid.wash > 0 && came.mid.wash < 1 && !came.mid.washMoves, `${say}: the backdrop fades in place: ${JSON.stringify(came.mid)}`);
    }

    await page.evaluate((s) => window.__sheets.watchClose(s), sel);
    await shut(sel);
    const left = await page.evaluate(() => window.__left);
    assert.equal(left.gone, true, `${say}: Close takes the sheet off the page at once`);
    assert.equal(left.focusOut, true, `${say}: focus leaves with the sheet, not ${left.focus}`);
    assert.deepEqual([left.after, left.back], [0, false], `${say}: 400 ms after Close nothing is left`);
    if (still) assert.equal(left.copies, 0, `${say}: Close leaves nothing to sink`);
    else {
      assert.equal(left.copies, 1, `${say}: one copy sinks`);
      const { start, mid, end, times, props } = left.motion;
      assert.deepEqual([start.seen, start.low], [1, 0], `${say}: it sinks from rest`);
      assert.ok(mid.seen > 0 && mid.seen < 1 && mid.low > 0 && mid.low < 16, `${say}: 60 ms into the close: ${JSON.stringify(mid)}`);
      assert.ok(end.seen < 0.001 && end.low > 15.99, `${say}: unseen and 16 px low by 150 ms: ${JSON.stringify(end)}`);
      assert.ok(times.every((t) => t === 150) && props.sort().join() === "opacity,transform", `${say}: closes in 150 ms on opacity and transform: ${times} ${props}`);
      assert.equal(mid.washMoves, false, `${say}: the backdrop fades out in place`);
      assert.deepEqual(left.changed, [], `${say}: the copy looks like the sheet`);
      assert.deepEqual(left.off, [], `${say}: the copy stands where the sheet stood`);
      assert.equal(left.layers[1], left.layers[0], `${say}: the copy stands on the sheet's own layer`);
      assert.deepEqual([left.names, left.inert, left.pressed], [[], true, false], `${say}: the copy has no names and takes nothing: ${JSON.stringify(left)}`);
    }

    // A second tap during the close: the same sheet where its button is on the table, else Build.
    const next = again ? [again, sel] : [BUILD_BUTTON, BUILD];
    const reopenButton = await opener();
    await reopenButton.tap();
    await page.locator(sel).waitFor();
    const two = await page.evaluate(([s, o, n]) => window.__sheets.reopen(s, o, n), [sel, ...next]);
    assert.deepEqual([two.sinking, two.copies, two.sheets, two.later], [still ? 0 : 1, 0, 1, 1], `${say}: a sheet opened during the close stands alone: ${JSON.stringify(two)}`);
    assert.deepEqual(two.changed, [], `${say}: at 200% text the copy looks like the sheet`);
    if (!still && two.wash && came.hasWash) assert.equal(two.start.wash, 1, `${say}: the next backdrop is there at once`);
    await shut(next[1]);
    await page.locator(next[1]).waitFor({ state: "detached" });

    await page.waitForFunction(() => !document.querySelector("[data-sheet-leaving]"));
    if (again && !still) {
      const cut = await page.evaluate(([s, o]) => window.__sheets.cutShort(s, o), [sel, again]);
      assert.ok(cut.open.seen < 1 && Math.abs(cut.close.start.seen - cut.open.seen) < 0.01 && Math.abs(cut.close.start.low - cut.open.low) < 0.1 && cut.after === 0,
        `${say}: closed while it rises, it sinks from there: ${JSON.stringify(cut)}`);
    }
    console.log(`ok   ${say}${still ? "" : `: 60 ms in, opacity ${came.mid.seen.toFixed(2)} and ${came.mid.low.toFixed(1)} px low`}`);
  }

  const say = `${tag}: Sound`;
  await menu.tap();
  await sheetAtRest(page.locator(MENU));
  await page.evaluate((s) => window.__sheets.watchSound(s), MENU);
  await page.getByTestId("sound-entry").tap();
  assert.deepEqual(await page.evaluate(() => window.__sound), { same: true, moving: 0, copies: 0 }, `${say}: takes the menu's place without moving`);
  await page.evaluate((s) => window.__sheets.watchClose(s), MENU);
  await shut(MENU);
  const left = await page.evaluate(() => window.__left);
  assert.deepEqual([left.gone, left.copies, left.changed ?? [], left.after], [true, still ? 0 : 1, [], 0], `${say}: sinks and is gone: ${JSON.stringify(left)}`);
  assert.deepEqual(left.off ?? [], [], `${say}: the copy stands where the sheet stood`);
  assert.equal(left.focusOut, true, `${say}: focus leaves with it, not ${left.focus}`);
  console.log(`ok   ${say}`);
  await ctx.close();
}

try {
  for (const v of SIZES) for (const still of [false, true]) await run(v, still);
  assert.deepEqual(errors, [], "no console or page errors");
  console.log(`sheet-motion-prove: PASS (${ENGINE})`);
} catch (e) {
  console.error(e, errors);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  process.exit(code);
}
