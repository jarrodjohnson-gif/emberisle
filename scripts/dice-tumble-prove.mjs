// #3234: the person's own roll tumbles onto the water beside the island and never over it, and nothing waits for it.
// In a practice game, with the two dice steered:
// - 390x844 and 1280x720, own roll: the dice and their sum never meet the island's box, from the first frame in the air to the
//   landed one; the event line has the roll within 700 ms; End turn can be pressed in the frame the roll is applied, and a
//   paying hex is ringed as the dice land, not before;
// - a page held for 300 ms as the dice go up, so that they land late, still rings no paying hex before they land (#3548);
// - a press 100 ms in lands them: the event line and the sum are there within 150 ms, and the dice stay to be read;
// - a bot's roll lies there already landed, in the same place, with no tumble;
// - reduced motion: the dice are there at once, with no animation on them at all, and the rings show at full strength;
// - until they land the goods, their +N, the seats' card counts, the lit number and the Duo's log card stay as they were;
// - 844x390, 568x320, 320x568, 466x678 and 890x626: the landed dice clear the island, the seats and the tray, no die under 28 px,
//   the sum at least 48 px;
// - no space for them (the search in dice-spot.ts given a full view) finds nothing rather than a spot over the land.
// Times are net of measured main-thread stalls, as roll-moment-prove's are.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 20_000;
const PORT = Number(process.env.VITE_PORT) || 8634;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) failures++;
};

// Before the app: main-thread stalls, and one roll recorded frame by frame and at each change of the page.
function recorder() {
  const gaps = [];
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    if (now - last > 20) gaps.push([last, now]);
    last = now;
  }, 10);
  window.__stall = (a, b) => gaps.reduce((n, [x, y]) => n + Math.max(0, Math.min(y, b) - Math.max(x, a) - 10), 0);
  const box = (el) => {
    const r = el?.getBoundingClientRect();
    return r && { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  window.__look = () => {
    const m = document.querySelector('[data-testid="roll-moment"]');
    const line = document.querySelector('[data-testid="log-line"]');
    const seen = (el) => !!el && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const sum = m?.querySelector('[data-testid="roll-sum"]');
    const end = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "End turn");
    const isle = window.__isle;
    return {
      at: performance.now(),
      up: !!m,
      // Every painted part, a face turning in the air included.
      parts: m ? [...m.querySelectorAll('[data-testid="die"], .die-side')].concat(seen(sum) ? [sum] : []).map(box) : [],
      dice: m ? [...m.querySelectorAll('[data-testid="die"]')].map((d) => ({ value: Number(d.dataset.value), side: d.offsetWidth })) : [],
      sum: seen(sum) ? { text: sum.textContent, px: parseFloat(getComputedStyle(sum).fontSize) } : null,
      line: seen(line) ? line.textContent.replace(/\s+/g, " ").trim() : "",
      moving: m ? m.getAnimations({ subtree: true }).map((a) => a.animationName ?? "script") : [],
      end: !!end && !end.disabled && seen(end),
      rings: isle.payRings?.children.length ?? 0,
      ringOpacity: isle.payRingMat?.opacity ?? 0,
      // What else could tell the roll early: the hand and its +N, the seats' card counts, the lit number, the log card.
      goods: [...document.querySelectorAll('[data-testid="hand-count"], [data-testid="seat-goods"]')].map((e) => e.textContent).join(),
      plus: document.querySelectorAll('[data-testid="resource-flash"]').length,
      // An upright phone has no strip of numbers.
      strip: !!document.querySelector('[data-testid="my-numbers"]'),
      lit: [...document.querySelectorAll('[data-testid="my-numbers"] [data-lit]')].map((e) => e.dataset.n).join(),
      card: document.querySelector('[data-testid="gap-log"] ol')?.textContent ?? null,
    };
  };
  // The island's box on screen: every corner of the land, at the water and at the cap.
  window.__land = () => {
    const at = window.__emberisle.getState().state.vertices.flatMap((v) => [0, 0.35].map((y) => window.__isle.screenAt(v.x, y, v.z)));
    const xs = at.map((p) => p.x), ys = at.map((p) => p.y);
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  };
}

// A practice game at the first roll of the seat wanted, the first-game tips off.
async function table(size) {
  const [width, height] = size.split("x").map(Number);
  const touch = width < 1000;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "no-preference" });
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(recorder);
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__isle?.caps.size > 0 && window.__emberisle.getState().state, null, { timeout: STEP_MS });
  const ready = await page.evaluate(async () => {
    const { chooseBotAction } = await import("/src/lib/game/ai.ts");
    const g = window.__emberisle;
    for (let i = 0; i < 600; i++) {
      const s = g.getState(), st = s.state;
      if (st.phase === "roll" && st.current === s.localId) return true;
      if (s.offer && s.offer.from !== s.localId) s.answerTrade(false);
      if (st.current === s.localId || (st.discardNeeded?.[s.localId] ?? 0) > 0) {
        const a = chooseBotAction(st, s.localId);
        if (a) s.dispatch(a, s.localId);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  });
  assert.ok(ready, `${size}: the person's turn to roll never came`);
  const skip = page.getByRole("button", { name: "Skip tips" });
  if (await skip.count()) await skip.first().click();
  await settled(page);
  // No pixels are read here, and software GL would hold the page for most of a tumble: the island steps, its picture is not drawn.
  await page.evaluate(() => (window.__isle.composer.render = () => {}));
  await page.evaluate(() => (window.__before = structuredClone(window.__emberisle.getState().state)));
  return page;
}

// The camera has settled on its fit, and the last roll's lit number and rings have gone out: still up in the air, they read as an
// early tell. A ring ages by the island's frames, so on slow software GL the roll before can leave one up this late (#3548).
const settled = (page) =>
  page.waitForFunction(() => {
    const now = JSON.stringify(window.__land());
    const same = now === window.__was && !document.querySelector("[data-lit]") && !window.__isle.payRings.children.length;
    window.__was = now;
    return same;
  }, null, { timeout: STEP_MS, polling: 200 });

// The same table back at the person's roll, with the last roll's moment gone.
async function again(page) {
  await page.waitForFunction(() => !document.querySelector('[data-testid="roll-moment"]'), null, { timeout: STEP_MS });
  await page.evaluate(() => {
    const g = window.__emberisle, now = g.getState().state;
    // An empty log too: another 8 with the same goods would read the same on the log card.
    g.setState({ state: { ...structuredClone(window.__before), seq: now.seq + 1, rolls: now.rolls ?? 0 }, gameLog: [] });
  });
  await settled(page);
}

// One 3+5, the seat's own through dispatch or a bot's, watched for 750 ms. `pressAt`: a press on the page that long after it.
// `stall`: the page is held that long once the island has the roll, before the dice's own clock starts.
const roll = (page, { bot = false, pressAt = 0, stall = 0 } = {}) =>
  page.evaluate(async ({ bot, pressAt, stall }) => {
    const g = window.__emberisle;
    if (stall) {
      const isle = window.__isle, spot = isle.diceStyle;
      isle.diceStyle = function () {
        isle.diceStyle = spot;
        const from = performance.now();
        while (performance.now() - from < stall);
        return spot.call(this);
      };
    }
    if (bot) {
      const st = structuredClone(g.getState().state);
      st.current = st.players.find((p) => p.id !== g.getState().localId).id;
      g.setState({ state: st });
    }
    // A hex that pays the person on 8 for certain: one with a building of theirs on it, off the wayfarer.
    const st = structuredClone(g.getState().state);
    const built = new Set(st.vertices.filter((v) => v.building?.playerId === g.getState().localId).flatMap((v) => v.hexes));
    st.hexes.find((h) => built.has(h.id) && h.terrain !== "waste" && h.id !== st.robberHex).pip = 8;
    g.setState({ state: st });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const real = crypto.getRandomValues.bind(crypto);
    const faces = [2, 4];
    crypto.getRandomValues = (b) => (faces.length && b.length === 1 ? ((b[0] = faces.shift()), b) : real(b));
    const looks = [];
    const watch = new MutationObserver(() => looks.push(window.__look()));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    const land = window.__land();
    const was = window.__look();
    const start = performance.now();
    let pressed = 0;
    if (pressAt) setTimeout(() => {
      pressed = performance.now();
      document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, pointerType: "touch", isPrimary: true }));
    }, pressAt);
    g.getState().dispatch({ type: "roll" }, st.current);
    crypto.getRandomValues = real;
    while (performance.now() - start - window.__stall(start, performance.now()) < 750) {
      await new Promise((r) => requestAnimationFrame(r));
      looks.push(window.__look());
    }
    watch.disconnect();
    const net = (at) => at - start - window.__stall(start, at);
    // The landing is a timer set as the dice appear: only a stall past its 600 ms can excuse it, so only that is taken off.
    const from = looks.find((l) => l.up)?.at;
    const air = (at) => at - from - window.__stall(from + 600, at);
    return { land, was, pressed: pressed && net(pressed), looks: looks.map((l) => ({ ...l, ms: net(l.at), air: air(l.at) })) };
  }, { bot, pressAt, stall });

const meets = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const over = (r) => r.looks.filter((l) => l.parts.some((p) => meets(p, r.land)));
const told = (r) => r.looks.find((l) => / rolled 8!$/.test(l.line));
const landed = (r) => r.looks.find((l) => l.sum);
// The goods, the +N, the lit number and the log card: as they were in every look before the dice land, and told as they do.
// The chip lights from an effect, so it may take the next look or two.
const kept = (r) => {
  const air = r.looks.filter((l) => l.up && !l.sum), down = landed(r);
  const early = air.filter((l) => l.goods !== r.was.goods || l.plus > r.was.plus || l.lit !== r.was.lit || l.card !== r.was.card);
  const chip = r.looks.find((l) => l.lit === "8");
  const told = !!down && down.goods !== r.was.goods && down.plus > 0 && (!r.was.strip || (!!chip && chip.at - down.at <= 100)) && (r.was.card === null || down.card !== r.was.card);
  return { ok: air.length > 0 && early.length === 0 && told, why: `${early.length} of ${air.length} looks in the air tell it; goods ${r.was.goods} to ${down?.goods}, +N ${down?.plus}, chip ${chip && down ? `${(chip.at - down.at).toFixed(0)} ms after` : r.was.strip ? "never" : "not shown here"}` };
};
const middle = (l) => { const p = l.parts; return [Math.min(...p.map((b) => b.left)) + Math.max(...p.map((b) => b.right)), Math.min(...p.map((b) => b.top)) + Math.max(...p.map((b) => b.bottom))].map((n) => Math.round(n / 2)); };

try {
  for (const size of ["390x844", "1280x720"]) {
    const page = await table(size);
    const own = await roll(page);
    const up = own.looks.find((l) => l.up);
    const down = landed(own), line = told(own);
    check(own.was.rings === 0, `${size}: no ring is left from the roll before`);
    console.log(`${size}: up ${up?.ms.toFixed(0)} ms, landed ${down?.ms.toFixed(0)} (${down?.air.toFixed(0)} in the air), told ${line?.ms.toFixed(0)}, ring ${own.looks.find((l) => l.rings)?.ms.toFixed(0)}; ${own.looks.length} looks`);
    const air = own.looks.filter((l) => l.up && !l.sum);
    check(air.some((l) => l.moving.filter((n) => /^die-tumble/.test(n)).length === 2), `${size}: both dice tumble on the person's own roll`);
    check(up && over(own).length === 0, `${size}: no part of the dice or the sum is over the island at any point (${over(own).length} of ${own.looks.length} looks)`);
    check(down && down.ms <= 650 && down.air <= 650 && down.sum.text === "8" && down.sum.px >= 48 && down.dice.map((d) => d.value).join() === "3,5", `${size}: they land by 600 ms on 3 and 5 with an 8 beside them (${down?.air.toFixed(0)} ms in the air, ${JSON.stringify(down?.sum)})`);
    check(line && line.ms <= 700, `${size}: the event line has the roll within 700 ms (${line?.ms.toFixed(0)})`);
    check(air.length > 0 && air.every((l) => !/ rolled 8!$/.test(l.line) && !l.rings), `${size}: neither the event line nor a ring gives it away before they land`);
    check(kept(own).ok, `${size}: the goods, their +N, the seats' counts and the lit number wait for the landing (${kept(own).why})`);
    check(own.looks.some((l) => l.sum && l.rings > 0), `${size}: a paying hex is ringed as they land`);
    check(up?.end, `${size}: End turn can be pressed from the dice's first frame`);
    await again(page);
    const slow = await roll(page, { stall: 300 });
    const late = slow.looks.filter((l) => l.up && !l.sum), from = slow.looks.find((l) => l.up)?.at;
    const ringAt = slow.looks.find((l) => l.rings)?.at - from, landAt = landed(slow)?.at - from;
    check(late.length > 0 && late.every((l) => !l.rings) && ringAt >= landAt, `${size}: held for 300 ms as the dice go up, no ring comes before they land (ring ${ringAt.toFixed(0)} ms after the dice, landed ${landAt.toFixed(0)}; ${late.filter((l) => l.rings).length} of ${late.length} looks in the air have one)`);
    await again(page);
    const tap = await roll(page, { pressAt: 100 });
    const tapped = told(tap), tapDown = landed(tap);
    check(tap.looks.filter((l) => l.ms < tap.pressed && l.up).at(-1)?.sum === null, `${size}: the press comes while they are in the air`);
    check(tapped && tapped.ms - tap.pressed <= 150 && tapDown && tapDown.ms - tap.pressed <= 150, `${size}: a press ${tap.pressed.toFixed(0)} ms in lands them and tells the roll within 150 ms (${(tapped?.ms - tap.pressed).toFixed(0)}, ${(tapDown?.ms - tap.pressed).toFixed(0)})`);
    check(tapDown && tapDown.goods !== tap.was.goods && tapDown.plus > 0, `${size}: and the goods come with them`);
    check(tapDown && tap.looks.some((l) => l.up && l.ms > tapDown.ms + 100), `${size}: and they stay to be read`);
    await again(page);
    const bot = await roll(page, { bot: true });
    const first = bot.looks.find((l) => l.up);
    check(first?.sum?.text === "8" && bot.looks.every((l) => !l.moving.some((n) => /^die-tumble/.test(n))), `${size}: a bot's dice are there already landed, with no tumble`);
    const rest = (r) => middle(r.looks.filter((l) => l.sum).at(-1));
    check(over(bot).length === 0 && Math.hypot(rest(bot)[0] - rest(own)[0], rest(bot)[1] - rest(own)[1]) <= 6, `${size}: in the same place as the person's (${rest(bot)} and ${rest(own)})`);
    await again(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const calm = await roll(page);
    const still = calm.looks.find((l) => l.up);
    check(still?.sum?.text === "8" && / rolled 8!$/.test(still.line), `${size}: reduced motion shows the landed dice and the roll at once`);
    check(still && still.goods !== calm.was.goods && still.plus > 0, `${size}: and the goods with them`);
    check(calm.looks.every((l) => l.moving.length === 0), `${size}: reduced motion runs no animation on them (${[...new Set(calm.looks.flatMap((l) => l.moving))]})`);
    const rings = calm.looks.filter((l) => l.rings);
    check(rings.length > 0 && rings.every((l) => l.ringOpacity === 1), `${size}: reduced motion rings the paying hexes without a fade`);
    check(over(calm).length === 0, `${size}: reduced motion, clear of the island`);
    await page.context().close();
  }

  const page = await table("844x390");
  for (const size of ["844x390", "568x320", "320x568", "466x678", "890x626"]) {
    const [width, height] = size.split("x").map(Number);
    await page.setViewportSize({ width, height });
    await again(page);
    if (size === "890x626") await page.getByTestId("gap-log").waitFor({ timeout: STEP_MS });
    const r = await roll(page);
    const l = landed(r);
    const hud = await page.evaluate(() => [...document.querySelectorAll('[data-testid="seat-strip"], [data-hud-stack]')].map((e) => e.getBoundingClientRect().toJSON()));
    const clear = l && !l.parts.some((p) => meets(p, r.land) || hud.some((h) => meets(p, h)));
    check(clear, `${size}: the landed dice and sum clear the island, the seats and the tray`);
    check(l && l.dice.every((d) => d.side >= 28) && l.sum.px >= 48, `${size}: dice ${l?.dice[0]?.side} px (28 or more), sum ${l?.sum?.px} px (48 or more)`);
    if (size !== "890x626") continue;
    check(r.was.card !== null && kept(r).ok, `${size}: the game log card, the goods and the lit number wait for the landing (${kept(r).why})`);
  }

  const { findSpot } = await vite.ssrLoadModule("/src/lib/scene/dice-spot.ts").catch(() => ({}));
  const view = { left: 0, top: 0, right: 400, bottom: 300 };
  check(findSpot?.(view, { left: 10, top: 10, right: 390, bottom: 290 }, []) === null, "an island that fills the view leaves no spot, not one over the land");
} finally {
  await browser.close();
  await vite.close();
}
check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
console.log(failures ? `dice-tumble-prove: ${failures} failed` : "dice-tumble-prove: all passed");
process.exit(failures ? 1 : 0);
