// #3171 (Jarrod's card 2026-12-27, B): on a sideways phone the column keeps the goods row and Roll in the places they take on your
// first roll, greyed, all through the roll-off and setup. A practice game at 844x390, 568x320, 956x440 and 678x466:
// - the five goods and Roll stand in the same places in the roll-off, in setup and on your first roll, and the island keeps its room;
// - the greyed ones are not controls: no button for a screen reader, nothing takes the focus, and a real tap does nothing;
// - the roll-off's own Roll is live in that place, and Cancel and Place take it over while a spot is picked;
// - a banner or the first-game tip stands in the column in the goods' place, over nothing that shows (#2012), at 100% and 200% text
//   wherever it fits in the column;
// - online, with the turn's clock and "Ask for more time" up, the greyed parts take only room that is over: the column does not scroll
//   for them and the roll-off's live Roll is as far in view as without them, at 100%, 150% and 200% text;
//   that Roll, the clock and the ask are whole in the column before anyone scrolls it, and the two buttons at least 44 px tall (#3258);
// - an upright phone and a sideways tablet have none of this.
// Run: npm run column-before-roll-prove [-- <folder for screenshots>].
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const SHOTS = process.argv[2] ?? "test-results/column-before-roll";
mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let failed = 0;
const check = (what, ok, saw) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || saw === undefined ? "" : ` ${JSON.stringify(saw)}`}`);
};
const BANNER = "Dune rolls a 4. · Dune places first, then Pine, Jarrod and Tide.";

// One seat's game at a step of the opening. Returns once the tray shows that step.
const show = async (page, step, banner = null) => {
  await page.evaluate(([step, banner]) => {
    const g = window.__emberisle;
    // The table the page opened, as it was in its roll-off: the first-game tip belongs to that one table.
    window.__opened ??= { state: structuredClone(g.getState().state), localId: g.getState().localId };
    const st = structuredClone(window.__opened.state);
    st.rollOff = { rolls: {}, pending: st.players.map((p) => p.id) };
    const me = st.players.find((p) => p.id === window.__opened.localId);
    const other = st.players.find((p) => p !== me);
    // Nobody plays by themselves here: a bot's turn would move the game on between two readings.
    for (const p of st.players) p.kind = "human";
    st.current = step.endsWith("theirs") ? other.id : me.id;
    if (!step.startsWith("rollOff")) {
      st.rollOff = null;
      st.phase = step.startsWith("setupRoad") ? "setupRoad" : step === "roll" ? "roll" : "setupSettle";
    }
    if (st.phase === "setupRoad" || st.phase === "roll") {
      const spots = st.vertices.filter((v) => v.hexes.length === 3);
      spots[2].building = { playerId: st.current, kind: "outpost" };
      if (st.phase === "setupRoad") st.lastSettle = spots[2].id;
      else spots[20].building = { playerId: me.id, kind: "outpost" };
    }
    if (step === "roll") Object.assign(me.resources, { timber: 1, clay: 1, grain: 1 });
    st.seq = (g.getState().state?.seq ?? 0) + 100;
    g.setState({ state: st, localId: me.id, mode: "ai", spectator: false, buildMode: "none", pendingPlace: null, banner, error: null, menuFor: null, offer: null, synced: g.getState().synced + 1, gameLog: [{ text: "Dune goes first.", at: Date.now() }] });
  }, [step, banner]);
  await page.waitForFunction((phase) => document.querySelector("[data-hud-stack]")?.dataset.phase === phase, step.replace("-theirs", ""));
  await page.waitForFunction(() => !document.querySelector("[data-rising]"));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};

const read = (page) => page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 2) / 2); };
  const seen = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
  const stack = document.querySelector("[data-hud-stack]");
  const goods = [...stack.querySelectorAll(".goods-tray .goods-card")];
  const roll = [...stack.querySelectorAll("[data-after-fortune], [data-testid='roll-early']")][0];
  const message = [...stack.querySelectorAll("[data-testid='banner'], [data-testid='first-game-coach']")].find(seen);
  const inside = (el) => { const a = el.getBoundingClientRect(), b = stack.getBoundingClientRect(); return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom + 0.5; };
  return {
    goods: goods.map(box), goodsSeen: goods.length > 0 && goods.every(seen), counts: goods.map((el) => el.querySelector(".goods-count").textContent).join(""),
    roll: roll ? box(roll) : null, rollSeen: seen(roll), rollLive: roll?.tagName === "BUTTON",
    message: message ? box(message) : null, inColumn: message ? inside(message) : null,
    hole: window.__isle.insets(), scrolls: stack.scrollHeight - stack.clientHeight,
    // Everything in the tray the keyboard or a screen reader can reach.
    reach: [...stack.querySelectorAll("button, [role='button'], [tabindex]")].filter((el) => seen(el) && !el.closest("[aria-hidden]")).map((el) => el.textContent.trim() || el.dataset.testid),
  };
});
const same = (a, b) => !!a && !!b && a.length === b.length && a.flat().every((n, i) => Math.abs(n - b.flat()[i]) <= 0.5);
const apart = (a, b) => !a || !b || a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];

async function open(width, height, tips) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => check(`${width}x${height}: no page error`, false, e.message));
  await page.addInitScript((tips) => {
    localStorage.setItem("emberisle-name", "Jarrod");
    if (!tips) localStorage.setItem("emberisle-first-game-coach", '"done"');
  }, tips);
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__isle && document.querySelector("[data-hud-stack]"));
  return { context, page };
}

async function column(width, height) {
  const tag = `${width}x${height}`;
  const { context, page } = await open(width, height, false);
  await show(page, "roll");
  const first = await read(page);
  await page.screenshot({ path: path.join(SHOTS, `${tag}-roll.png`) });
  check(`${tag} first roll: five goods and a live Roll`, first.goods.length === 5 && first.goodsSeen && first.rollLive && first.rollSeen, first);

  for (const step of ["rollOff", "rollOff-theirs", "setupSettle", "setupSettle-theirs", "setupRoad", "setupRoad-theirs"]) {
    await show(page, step);
    const now = await read(page);
    if (step === "setupSettle" || step === "rollOff-theirs") await page.screenshot({ path: path.join(SHOTS, `${tag}-${step}.png`) });
    check(`${tag} ${step}: the five goods show in their first-roll places, each at 0`, now.goodsSeen && same(now.goods, first.goods) && now.counts === "00000", { now: now.goods, first: first.goods });
    check(`${tag} ${step}: Roll shows in its first-roll place`, now.rollSeen && same([now.roll ?? []], [first.roll]), { now: now.roll, first: first.roll });
    check(`${tag} ${step}: the island keeps its room and the column does not scroll`, JSON.stringify(now.hole) === JSON.stringify(first.hole) && now.scrolls <= 0, { now: now.hole, first: first.hole, scrolls: now.scrolls });
    if (step === "rollOff") {
      check(`${tag} ${step}: Roll is live and the one thing to press`, now.rollLive && now.reach.join() === "Roll", now.reach);
      continue;
    }
    check(`${tag} ${step}: nothing greyed is a control`, !!now.roll && !now.rollLive && now.reach.length === 0, now.reach);
    // Real taps on the greyed Roll and the middle card: the game, the focus and the open sheets stay as they were.
    const state = () => page.evaluate(() => { const g = window.__emberisle.getState(); return JSON.stringify([g.state.seq, g.state.phase, g.state.dice, g.buildMode, g.pendingPlace?.id, document.activeElement?.tagName, document.querySelectorAll("[role='dialog']").length]); });
    const before = await state();
    for (const [l, t, r, b] of [now.roll, now.goods[2]].filter(Boolean)) await page.touchscreen.tap((l + r) / 2, (t + b) / 2);
    await page.waitForTimeout(100);
    const after = await state();
    check(`${tag} ${step}: a tap on them does nothing`, after === before, { before, after });
  }

  // A picked spot: Cancel and Place take the button's place and the goods stay.
  await show(page, "setupSettle");
  await page.evaluate(() => { const g = window.__emberisle; g.getState().setPendingPlace({ kind: "vertex", id: g.getState().highlights().vertices[0] }); });
  await page.getByTestId("place-chip").waitFor();
  const picked = await read(page);
  const place = await page.getByTestId("place-chip").evaluate((el) => { const r = el.getBoundingClientRect(); return [r.top, r.bottom]; });
  check(`${tag} a picked spot: Place is where Roll was and the goods stay`, !picked.roll && !!first.roll && Math.abs(place[0] - first.roll[1]) <= 0.5 && Math.abs(place[1] - first.roll[3]) <= 0.5 && picked.goodsSeen && same(picked.goods, first.goods), { place, picked });

  // The first goods in hand, still in setup: the live row is where the greyed one was.
  await show(page, "setupRoad");
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    st.players[0].resources.ore = 1;
    st.seq++;
    g.setState({ state: st });
  });
  await page.getByTestId("hand-dock").waitFor();
  await page.waitForFunction(() => !document.querySelector("[data-rising], [data-testid='resource-flash']"));
  const held = await read(page);
  check(`${tag} first goods in setup: the live row and greyed Roll are in the same places`, held.goods.length === 5 && same(held.goods, first.goods) && held.rollSeen && !held.rollLive && same([held.roll], [first.roll]), held);
  await context.close();
}

// The message in the column: over nothing that shows. The goods and Roll come back when it goes.
async function messages(width, height) {
  const { context, page } = await open(width, height, true);
  for (const scale of [1, 2]) {
    await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; window.dispatchEvent(new Event("resize")); }, scale);
    for (const [what, step, banner] of [["banner", "rollOff-theirs", BANNER], ["tip", "setupSettle", null]]) {
      const tag = `${width}x${height} ${scale * 100}% ${what}`;
      await show(page, step, banner);
      if (what === "tip" && scale === 1) await page.getByTestId("first-game-coach").waitFor();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const now = await read(page);
      await page.screenshot({ path: path.join(SHOTS, `${width}x${height}-${scale * 100}-${what}.png`) });
      // 200% text on the shortest phone has no room for four lines in the column, before this change or after it.
      if (scale === 1 || (what === "banner" && height > 340)) check(`${tag}: is in the column`, now.inColumn === true, now);
      const over = [now.goodsSeen && now.goods.some((g) => !apart(now.message, g)) && "goods", now.rollSeen && !apart(now.message, now.roll) && "Roll"].filter(Boolean);
      check(`${tag}: covers nothing that shows`, over.length === 0, { over, now });
      if (scale === 1) check(`${tag}: Roll stays`, now.rollSeen, now);
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ""; window.dispatchEvent(new Event("resize")); });
  await show(page, "rollOff-theirs");
  const after = await read(page);
  check(`${width}x${height}: the goods and Roll are back when the banner goes`, after.goodsSeen && after.rollSeen, after);
  await context.close();
}

// The clock and "Ask for more time" take a row or two. The same moment is read with the greyed parts and with them taken out.
async function online(width, height) {
  const { context, page } = await open(width, height, false);
  // `without`: the greyed parts are lifted out of the page while it is read, so no rule that looks for them applies, then put back.
  const reach = (without) => page.evaluate((without) => {
    const lifted = without ? [...document.querySelectorAll(".early-slot")].map((el) => { const mark = document.createComment(""); el.replaceWith(mark); return [mark, el]; }) : [];
    const stack = document.querySelector("[data-hud-stack]");
    const seen = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
    const roll = stack.querySelector("[data-after-fortune]");
    const whole = (el) => { if (!el) return false; const a = el.getBoundingClientRect(), b = stack.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom && (el.tagName !== "BUTTON" || a.height >= 43.5) && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight + 1; };
    const ask = stack.querySelector('[data-testid="turn-extension-ask"]'), clock = stack.querySelector('[data-testid="turn-countdown"]');
    const out = {
      whole: { roll: whole(roll), ask: whole(ask), clock: whole(clock) }, tall: [clock, ask, roll].map((el) => el && Math.round(el.getBoundingClientRect().height)), at: stack.scrollTop,
      scrolls: stack.scrollHeight - stack.clientHeight, roll: roll ? Math.round(stack.getBoundingClientRect().bottom - roll.getBoundingClientRect().bottom) : null,
      ask: !!document.querySelector('[data-testid^="turn-extension-"]'), clock: !!document.querySelector('[data-testid="turn-countdown"]'),
      goods: seen(stack.querySelector(".hand-early")), greyRoll: seen(stack.querySelector(".roll-early")),
    };
    for (const [mark, el] of lifted) mark.replaceWith(el);
    return out;
  }, without);
  for (const percent of [100, 150, 200]) {
    await page.evaluate((percent) => { document.documentElement.style.fontSize = `${percent}%`; window.dispatchEvent(new Event("resize")); }, percent);
    for (const step of ["rollOff", "setupSettle"]) {
      const tag = `${width}x${height} online ${percent}% ${step}`;
      await show(page, step);
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = g.getState().state;
        const deadline = Date.now() + 25_000;
        const ext = { target: st.current, key: "k", result: null, vote: null };
        const base = { getTurnExtension: () => ext, subscribeTurnExtension: () => () => {} };
        const net = new Proxy(base, { get: (o, k) => (k in o ? o[k] : k === "then" ? undefined : () => undefined) });
        g.setState({ net, mode: "online", connectionHealth: { status: "Reachable", rtt: 40 }, clockSkew: 0, turnTimer: { player: st.current, deadline, at: deadline, host: Date.now() } });
      });
      await page.getByTestId("turn-countdown").waitFor();
      await page.waitForFunction(() => document.querySelector('[data-testid^="turn-extension-"]'));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const now = await reach(false);
      await page.screenshot({ path: path.join(SHOTS, `${width}x${height}-online-${percent}-${step}.png`) });
      const bare = await reach(true);
      check(`${tag}: the clock and the ask are up`, now.clock && now.ask, now);
      check(`${tag}: the column scrolls no more than without the greyed parts`, now.scrolls <= bare.scrolls, { now, bare });
      check(`${tag}: ${step === "rollOff" ? "the live Roll is where it is without them" : "there is no live Roll"}`, now.roll === bare.roll && (step === "rollOff") === (now.roll !== null), { now, bare });
      if (step === "rollOff") check(`${tag}: Roll, the clock and the ask are whole in the column at rest`, now.at === 0 && now.whole.roll && now.whole.ask && now.whole.clock, now);
      if (percent === 100 && height > 340) check(`${tag}: the greyed goods show`, now.goods, now);
    }
    await page.evaluate(() => window.__emberisle.setState({ mode: "ai", turnTimer: null, net: null }));
  }
  await context.close();
}

async function elsewhere(width, height) {
  const { context, page } = await open(width, height, false);
  for (const step of ["rollOff-theirs", "setupSettle"]) {
    await show(page, step);
    const now = await read(page);
    check(`${width}x${height} ${step}: no goods row or Roll before the first roll`, now.goods.length === 0 && !now.roll, now);
  }
  await context.close();
}

try {
  await Promise.all([column(844, 390), column(568, 320), messages(844, 390)]);
  await Promise.all([column(956, 440), column(678, 466), messages(568, 320)]);
  await Promise.all([online(568, 320), online(667, 375), online(844, 390)]);
  await Promise.all([elsewhere(390, 844), elsewhere(1180, 820)]);
} catch (e) {
  check("the proof ran to its end", false, String(e));
} finally {
  await browser.close();
  await vite.close();
}
console.log(failed ? `column-before-roll-prove: ${failed} FAILED` : "column-before-roll-prove: ok");
process.exit(failed ? 1 : 0);
