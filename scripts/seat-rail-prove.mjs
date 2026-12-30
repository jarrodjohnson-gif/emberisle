// #443: each seat is one line with the points as the number. In hotseat at 1280x720 (the rail), 390x844, 667x375 and
// 844x390 (the strip, touch), and (#2656) the Duo's 890x626, 626x890, 678x466 and 466x678, 320x568 and 568x320 (the strip,
// touch, with safe-area insets):
// - (#1544) a strip seat is 44 px tall with its points as "N pts" at 12 px; a rail seat is 44 to 52 px tall (two lines)
//   with its points a bold 15 px number; no seat text says "0 goods", "0 fortunes", "goods ·" or " vp"; the rail names
//   the hand in words ("3 cards", "1 card", "0 cards", "1 fortune", no fortune part at zero), the strip shows no counts;
// - (#485) names read whole (no ellipsis) or in the #420 short form, with and without the Watching chip and on an away seat,
//   and no seat menu label wraps, at every size;
// - the roll-off die is on every seat during the roll-off and on none once it is settled;
// - exactly the seat on turn carries `seat-turn`, aria-current and the white pill (#1544: no ring on its dot), and they move
//   when the turn moves; under reduced motion the pill stays;
// - your own seat shows your hidden points as "+N" ("N points, plus N hidden" for screen readers) and nobody else's does;
// - tapping a seat opens its facts, which match the line, tapping again closes them; your own facts list your fortunes by
//   kind ("wayfarer ×1 · points ×2 (1 new)", the README's names, #423);
// - a dropped seat shows a visible reconnecting marker at every size and its facts say so;
// - no seat overlaps the Table menu button or the Watching chip, and every seat is inside the viewport.
// Zero console errors. Saves test-results/seat-rail-<size>.png. Run: npm run seat-rail-prove
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { sheetAtRest } from "./sheet-at-rest.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8443;
const VIEWS = [
  { tag: "1280x720", width: 1280, height: 720, seat: "rail" },
  { tag: "390x844", width: 390, height: 844, touch: true, seat: "seat" },
  { tag: "667x375", width: 667, height: 375, touch: true, seat: "seat" },
  { tag: "844x390", width: 844, height: 390, touch: true, seat: "seat" },
  // #2656: the Duo (inner and outer, both ways), the 320x568 phone and the SE sideways (no notch, no insets), on touch with
  // their safe areas; every touch size draws the strip.
  { tag: "890x626", width: 890, height: 626, touch: true, seat: "seat", insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "626x890", width: 626, height: 890, touch: true, seat: "seat", insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "678x466", width: 678, height: 466, touch: true, seat: "seat", insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { tag: "466x678", width: 466, height: 678, touch: true, seat: "seat", insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { tag: "320x568", width: 320, height: 568, touch: true, seat: "seat", insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { tag: "568x320", width: 568, height: 320, touch: true, seat: "seat", insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];

// #2302: a desktop window (fine pointer, 768 px wide or more) that is short. A real practice game against the bots, through
// the roll-off, setup, the roll and the main phase (and the wayfarer when a 7 lands): at every step no seat comes within
// 8 px of the tray (`[data-hud-stack]`), the first-game tip, the turn banner (the game's own, and one set at each step),
// Skip tips or the Table menu button. A window too short for the rail (four seats: under 492 px tall) shows the seats as
// the strip in the header, 44 px cells of at most 96 px from the rail's corner, the island's hole free on the left, and a
// tapped seat opens the menu as a sheet inside the window; 890x626 and 1280x720 keep the rail, its hole and the centred
// tray. Saves test-results/seat-rail-short-<size>.png in the main phase with the tip showing.
const SHORT = [
  { tag: "844x390", width: 844, height: 390, seat: "seat" },
  { tag: "852x393", width: 852, height: 393, seat: "seat" },
  { tag: "956x440", width: 956, height: 440, seat: "seat" },
  { tag: "890x626", width: 890, height: 626, seat: "rail" },
  { tag: "1280x720", width: 1280, height: 720, seat: "rail" },
];
const SHORT_MS = 120_000;

mkdirSync("test-results", { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
let code = 0;

async function shortWindow(v) {
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(`short ${v.tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`short ${v.tag}: ${e}`));
  const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: SHORT_MS });
  const phase = () => page.evaluate(() => window.__emberisle.getState().state.phase);
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await until(() => window.__emberisle.getState().state?.phase === "rollOff");
  await page.locator('[data-testid^="rail-p"], [data-testid^="seat-p"]').first().waitFor();
  // Every seat against the tray, the tip, the banner, Skip tips and the menu button that show now; then once more under a
  // banner set here.
  const meets = () =>
    page.evaluate((sel) => {
      const hit = (a, b) => a.left < b.right + 8 && b.left < a.right + 8 && a.top < b.bottom + 8 && b.top < a.bottom + 8;
      const box = (r) => [r.left, r.top, r.right, r.bottom].map(Math.round).join(",");
      const others = [["tray", "[data-hud-stack]"], ["tip", '[data-testid="first-game-coach"]'], ["banner", '[data-testid="banner"]'], ["Skip tips", "[data-coach-skip-slot] > *"], ["menu button", '[aria-label="Table menu"]']]
        .flatMap(([name, sel]) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length).map((el) => [name, el.getBoundingClientRect()]));
      const cards = [...document.querySelectorAll('[data-testid^="rail-p"], [data-testid^="seat-p"]')].map((el) => [el.dataset.testid, el.getBoundingClientRect()]);
      const mine = cards.filter(([id]) => id.startsWith(`${sel}-p`));
      return {
        seen: others.map(([name]) => name),
        seats: mine.length,
        other: cards.length - mine.length,
        cells: mine.map(([, r]) => [Math.round(r.width), Math.round(r.height)]),
        first: mine.length ? Math.round(Math.min(...mine.map(([, r]) => r.left))) : null,
        hole: window.__isle.insets().left,
        offCentre: (() => {
          const r = document.querySelector("[data-hud-stack]").getBoundingClientRect();
          return Math.round(Math.abs(r.left - (innerWidth - r.right)));
        })(),
        hits: cards.flatMap(([id, c]) => others.filter(([, o]) => hit(c, o)).map(([name, o]) => `${id} ${box(c)} is within 8 px of the ${name} ${box(o)}`)),
      };
    }, v.seat);
  const seen = new Set();
  const check = async (moment) => {
    await page.waitForTimeout(250);
    for (const banner of [false, true]) {
      // The game clears its banner on a timer, which can take the one set here with it: set it until it shows.
      if (banner) await until(() => !!document.querySelector('[data-testid="banner"]') || void window.__emberisle.setState({ banner: "Ember rolled 9!" }));
      const m = await meets();
      m.seen.forEach((n) => seen.add(n));
      assert.deepEqual(m.hits, [], `short ${v.tag} ${moment}${banner ? " (banner)" : ""}: a seat meets the HUD`);
      const strip = v.seat === "seat";
      assert.ok(m.seats === 4 && m.other === 0 && m.first === 12 && m.hole === (strip ? 12 : 216), `short ${v.tag} ${moment}: four seats on the ${strip ? "strip" : "rail"} from x 12, the island's hole ${strip ? 12 : 216} px from the left ${JSON.stringify(m)}`);
      if (strip) assert.ok(m.cells.every(([w, h]) => h === 44 && w >= 44 && w <= 96), `short ${v.tag} ${moment}: strip cells 44 px tall, 44 to 96 px wide ${JSON.stringify(m.cells)}`);
      if (!strip) assert.ok(m.offCentre <= 1, `short ${v.tag} ${moment}: the tray is ${m.offCentre} px off centre`);
      if (banner) await page.evaluate(() => window.__emberisle.setState({ banner: null }));
    }
  };
  const moments = [];
  const roll = page.getByRole("button", { name: "Roll", exact: true });
  await roll.waitFor({ timeout: SHORT_MS });
  await check("roll-off");
  moments.push("roll-off");
  // #2907: neither loop may run to the job limit; a state they do not get out of fails here and says what it is.
  const stuck = async (loop) =>
    assert.fail(`short ${v.tag}: ${loop} still going after ${SHORT_MS / 1000} s ${await page.evaluate(() => {
      const g = window.__emberisle.getState();
      const s = g.state;
      return JSON.stringify({ phase: s.phase, turn: s.turn, current: s.current, mine: s.current === g.localId, pendingSteal: g.pendingSteal, pendingPlace: g.pendingPlace, discardNeeded: s.discardNeeded, offer: g.offer, rollOff: s.rollOff, error: g.error });
    })}`);
  const rollOffEnd = Date.now() + SHORT_MS;
  while ((await phase()) === "rollOff") {
    if (Date.now() > rollOffEnd) await stuck("the roll-off");
    if (await roll.isVisible()) await roll.click().catch(() => {});
    await page.waitForTimeout(200);
  }
  // Setup and the bots' turns by the store, as the board's pick would; every own setup step is checked.
  const drive = async (stop) => {
    const end = Date.now() + SHORT_MS;
    for (;;) {
      if (Date.now() > end) await stuck(`drive("${stop}")`);
      const s = await page.evaluate(() => {
        const g = window.__emberisle.getState();
        return { phase: g.state.phase, mine: g.state.current === g.localId, steal: g.pendingSteal?.targets[0] ?? null, discard: g.state.discardNeeded[g.localId] ?? 0 };
      });
      if (s.phase === stop && s.mine) return;
      // #2907: a hex with two seats to rob waits for the choice with the phase still "robber", so the choice comes first.
      if (s.steal) await page.evaluate((id) => window.__emberisle.getState().chooseSteal(id), s.steal);
      else if (s.mine && (s.phase === "setupSettle" || s.phase === "setupRoad" || s.phase === "robber")) {
        const moment = s.phase === "robber" ? "wayfarer" : "setup";
        if (!moments.includes(`${moment} ${s.phase}`)) {
          await check(`${moment} (${s.phase})`);
          moments.push(`${moment} ${s.phase}`);
        }
        await page.evaluate((ph) => {
          const g = window.__emberisle.getState();
          const hi = g.highlights();
          if (ph === "setupSettle") g.pickVertex(hi.vertices[0]);
          else if (ph === "setupRoad") g.pickEdge(hi.edges[0]);
          else g.pickHex(hi.hexes[0]);
          if (window.__emberisle.getState().pendingPlace) window.__emberisle.getState().confirmPlace();
        }, s.phase);
      } else if (s.phase === "discard" && s.discard > 0) {
        await page.evaluate((n) => {
          const g = window.__emberisle.getState();
          const me = g.state.players.find((x) => x.id === g.localId);
          const give = {};
          for (const r of Object.keys(me.resources)) {
            const k = Math.min(me.resources[r], n);
            if (k) give[r] = k;
            n -= k;
          }
          g.dispatch({ type: "discard", resources: give });
        }, s.discard);
      }
      await page.waitForTimeout(150);
    }
  };
  await drive("roll");
  await roll.waitFor({ timeout: SHORT_MS });
  await check("roll");
  moments.push("roll");
  await roll.click();
  await drive("main");
  await page.getByRole("button", { name: "End turn" }).waitFor({ timeout: SHORT_MS });
  await check("main");
  moments.push("main");
  const step = await page.getByTestId("first-game-coach").getAttribute("data-step").catch(() => null);
  // The picture waits for the bots' last moves to leave the island, so it shows the table at rest.
  await until(() => !document.querySelector('[data-testid="bot-moment"], [data-testid="turn-moment"]'));
  await page.screenshot({ path: `test-results/seat-rail-short-${v.tag}.png` });
  // A tapped seat opens its menu inside the window (on the strip: the sheet), and Esc closes it.
  const me = await page.evaluate(() => window.__emberisle.getState().localId);
  await page.getByTestId(`${v.seat}-${me}`).getByRole("button").click();
  const menu = page.getByTestId("player-menu");
  await menu.waitFor();
  await sheetAtRest(menu);
  const box = await menu.boundingBox();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= v.width + 0.5 && box.y + box.height <= v.height + 0.5, `short ${v.tag}: the seat menu is inside the window ${JSON.stringify(box)}`);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.ok(seen.has("tray") && seen.has("tip") && seen.has("banner"), `short ${v.tag}: the check saw the tray, the tip and the banner ${JSON.stringify([...seen])}`);
  console.log(`short ${v.tag}: four seats on the ${v.seat === "seat" ? "strip" : "rail"}, none within 8 px of the tray, the tip, the banner, Skip tips or the menu (${moments.join(", ")}; tip ${step ?? "gone"} in the main phase), the menu inside the window${v.seat === "rail" ? ", the tray centred" : ""}`);
  await ctx.close();
}
try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch });
    const page = await ctx.newPage();
    if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
    page.on("console", (m) => m.type() === "error" && errors.push(`${v.tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${v.tag}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    const ids = await page.evaluate(() => window.__emberisle.getState().state.players.map((p) => p.id));
    const seat = (id) => page.getByTestId(`${v.seat}-${id}`);
    await seat(ids[0]).waitFor();
    // #1544: the pill fades in over 200 ms, so a read waits for the seats' transitions to end.
    const settle = () => page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await Promise.all(document.getAnimations().filter((a) => a.effect?.target?.closest?.(".seat-card")).map((a) => a.finished.catch(() => {})));
    });

    // Every seat line, read from the page: its box, the text drawn in it, the largest font and the one on the points.
    const lines = () =>
      page.evaluate((sel) => {
        const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).position !== "absolute";
        return [...document.querySelectorAll(`[data-testid^="${sel}-p"]`)].map((el) => {
          const r = el.getBoundingClientRect();
          const texts = [...el.querySelectorAll("*")].filter((x) => shown(x) && [...x.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()));
          const vp = el.querySelector('[data-testid="seat-vp"]');
          const dot = el.querySelector(".seat-dot");
          const ds = getComputedStyle(dot);
          const button = el.querySelector("button");
          return {
            id: el.dataset.testid,
            h: Math.round(r.height),
            box: { l: r.left, t: r.top, r: r.right, b: r.bottom },
            inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
            text: el.textContent,
            clipped: [...el.querySelectorAll('[data-testid="seat-name"],[data-testid="seat-away"] > span:nth-child(2)')].filter((x) => shown(x) && x.scrollWidth > x.clientWidth).map((x) => x.textContent),
            spill: texts.filter((x) => x.getBoundingClientRect().top < r.top || x.getBoundingClientRect().bottom > r.bottom).length,
            maxFont: Math.max(...texts.map((x) => parseFloat(getComputedStyle(x).fontSize))),
            vpShown: shown(vp),
            vpFont: parseFloat(getComputedStyle(vp).fontSize),
            vpWeight: getComputedStyle(vp).fontWeight,
            vp: vp.textContent,
            goods: el.querySelector('[data-testid="seat-goods"]')?.textContent ?? null,
            fortunes: el.querySelector('[data-testid="seat-fortunes"]')?.textContent ?? null,
            die: [...el.querySelectorAll('[data-testid="rolloff-die"]')].filter(shown).length,
            away: (() => {
              const a = el.querySelector('[data-testid="seat-away"]');
              return a ? { w: Math.round(a.getBoundingClientRect().width), word: shown(a.lastElementChild.previousElementSibling) } : null;
            })(),
            turn: el.classList.contains("seat-turn"),
            pill: getComputedStyle(el).backgroundColor === "rgb(251, 253, 252)",
            current: button.getAttribute("aria-current"),
            expanded: button.getAttribute("aria-expanded"),
            dotAnim: ds.animationName,
            dotRing: ds.outlineStyle !== "none" && parseFloat(ds.outlineWidth) >= 2,
          };
        });
      }, v.seat);
    const current = () => page.evaluate(() => window.__emberisle.getState().state.current);
    const checkLines = (ls, phase) => {
      assert.equal(ls.length, 4, `${v.tag} ${phase}: four seats`);
      for (const l of ls) {
        assert.ok(v.seat === "rail" ? l.h >= 44 && l.h <= 52 : l.h === 44, `${v.tag} ${phase}: ${l.id} is ${l.h} px tall`);
        assert.ok(l.inView, `${v.tag} ${phase}: ${l.id} is off screen ${JSON.stringify(l.box)}`);
        assert.equal(l.spill, 0, `${v.tag} ${phase}: ${l.id} has ${l.spill} text nodes outside its box`);
        // #420: a strip cell under 100 px shows the die without the points during the roll-off.
        if (l.vpShown) assert.ok(v.seat === "rail" ? l.vpFont === 15 && l.vpFont === l.maxFont && Number(l.vpWeight) >= 700 : l.vpFont === 12 && /^\d+ pts/.test(l.vp), `${v.tag} ${phase}: ${l.id} points ${l.vpFont}px/${l.vpWeight} "${l.vp}"`);
        else assert.ok(phase === "rollOff" && l.die === 1 && l.box.r - l.box.l < 100, `${v.tag} ${phase}: ${l.id} hides its points outside a narrow roll-off cell`);
        assert.doesNotMatch(l.text, /0 goods|0 fortunes|goods ·| vp\b/, `${v.tag} ${phase}: ${l.id} says "${l.text}"`);
      }
    };
    // #485: a name is drawn whole or as its short form, never with an ellipsis (nor is the away word).
    const noClip = (ls, phase) => {
      for (const l of ls) assert.deepEqual(l.clipped, [], `${v.tag} ${phase}: ${l.id} clips ${JSON.stringify(l.clipped)} in a ${Math.round(l.box.r - l.box.l)} px cell`);
    };
    const checkTurn = (ls, id, phase) => {
      const on = ls.filter((l) => l.turn);
      assert.deepEqual(on.map((l) => l.id), [`${v.seat}-${id}`], `${v.tag} ${phase}: seat-turn on ${JSON.stringify(on.map((l) => l.id))}, turn is ${id}`);
      assert.ok(ls.every((l) => l.turn === (l.current === "true")), `${v.tag} ${phase}: aria-current follows the turn`);
      assert.ok(on[0].dotAnim === "none" && !on[0].dotRing && on[0].pill && ls.filter((l) => !l.turn).every((l) => !l.pill), `${v.tag} ${phase}: the seat on turn is the one white pill, its dot static with no ring ${JSON.stringify({ anim: on[0].dotAnim, ring: on[0].dotRing, pill: on[0].pill })}`);
      assert.ok(ls.filter((l) => !l.turn).every((l) => l.dotAnim === "none" && !l.dotRing), `${v.tag} ${phase}: the other dots are still`);
    };

    // Roll-off: a die on every seat, no counts yet (nobody holds anything).
    let ls = await lines();
    checkLines(ls, "rollOff");
    checkTurn(ls, await current(), "rollOff");
    assert.ok(ls.every((l) => l.die === 1), `${v.tag} rollOff: a die on every seat`);
    assert.ok(ls.every((l) => l.goods === (v.seat === "rail" ? "0 cards" : null) && l.fortunes === null), `${v.tag} rollOff: an empty seat reads "0 cards" on the rail and no fortune; the strip shows no counts`);

    // The turn moves: so does the pulse, and only the pulse.
    const next = ids[2];
    await page.evaluate((id) => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      st.current = id;
      g.setState({ state: st });
    }, next);
    await settle();
    checkTurn(await lines(), next, "turn moved");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await settle();
    const calm = (await lines()).find((l) => l.turn);
    assert.ok(calm.dotAnim === "none" && calm.pill, `${v.tag}: under reduced motion the pill stays and the pulse stops ${JSON.stringify({ anim: calm.dotAnim, pill: calm.pill })}`);
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Through the roll-off and setup to the main phase: the die leaves, the hands fill, your hidden points show as +N.
    const mid = await page.evaluate(async () => {
      const g = window.__emberisle;
      for (let i = 0; i < 60; i++) {
        const s = g.getState();
        const ph = s.state.phase;
        const hi = s.highlights();
        if (ph === "rollOff") s.dispatch({ type: "roll" });
        else if (ph === "setupSettle" && hi.vertices[0]) s.pickVertex(hi.vertices[0]);
        else if (ph === "setupRoad" && hi.edges[0]) s.pickEdge(hi.edges[0]);
        else if (ph === "roll") s.dispatch({ type: "roll" });
        else if (ph === "robber" && hi.hexes[0]) {
          s.pickHex(hi.hexes[0]);
          const steal = g.getState().pendingSteal;
          if (steal) g.getState().chooseSteal(steal.targets[0]);
        } else break;
      }
      const st = structuredClone(g.getState().state);
      // The seat on turn is the actor in hotseat, so its hidden points show; another seat's never do.
      st.players.forEach((p) => {
        p.hidden = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
        p.boughtThisTurn = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
      });
      const me = st.players.find((p) => p.id === st.current);
      const [a, b, c] = st.players.filter((p) => p !== me);
      me.hidden.vp = 2;
      me.hidden.knight = 1;
      me.boughtThisTurn.vp = 1;
      b.hidden.vp = 1;
      a.resources = { timber: 2, clay: 1, wool: 0, grain: 0, ore: 0 };
      b.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
      c.resources = { timber: 0, clay: 0, wool: 1, grain: 0, ore: 0 };
      g.setState({ state: st });
      return { phase: st.phase, me: me.id, a: a.id, b: b.id, c: c.id };
    });
    assert.equal(mid.phase, "main", `${v.tag}: reached the main phase`);
    await settle();
    ls = await lines();
    checkLines(ls, "main");
    checkTurn(ls, mid.me, "main");
    noClip(ls, "main");
    const by = (id) => ls.find((l) => l.id === `${v.seat}-${id}`);
    assert.ok(ls.every((l) => l.die === 0), `${v.tag} main: no roll-off die after the roll-off`);
    // On a strip cell under 200 px the counts yield to the name (the facts are a tap away), so they are read where they fit.
    const cellW = by(mid.a).box.r - by(mid.a).box.l;
    const wide = v.seat === "rail" || cellW >= 200;
    const counts = v.seat === "rail";
    console.log(`${v.tag}: cells ${Math.round(cellW)} px, counts ${counts ? "shown" : "folded into the facts"}`);
    if (counts) {
      assert.equal(by(mid.a).goods, "3 cards", `${v.tag} main: seat a shows 3 cards, got ${JSON.stringify(by(mid.a).goods)}`);
      assert.equal(by(mid.b).fortunes, "1 fortune", `${v.tag} main: seat b shows 1 fortune, got ${JSON.stringify(by(mid.b).fortunes)}`);
      assert.equal(by(mid.c).goods, "1 card", `${v.tag} main: seat c shows 1 card`);
    }
    assert.equal(by(mid.b).goods, counts ? "0 cards" : null, `${v.tag} main: seat b holds nothing and reads "0 cards" on the rail, no count on the strip`);
    if (!counts) assert.ok(ls.every((l) => l.goods === null && l.fortunes === null), `${v.tag} main: the strip leaves the counts to the seat sheet`);
    assert.equal(by(mid.c).fortunes, null, `${v.tag} main: seat c has no fortune and shows no fortunes count`);
    assert.match(by(mid.me).vp, counts ? /^\d+ points, plus 2 hidden\+2$/ : /^\d+ pts points, plus 2 hidden$/, `${v.tag} main: your seat shows your hidden points, got ${JSON.stringify(by(mid.me).vp)}`);
    assert.ok(ls.filter((l) => l.id !== `${v.seat}-${mid.me}`).every((l) => !/\+|hidden/.test(l.vp)), `${v.tag} main: nobody else's hidden points show, on screen or in the read-out`);
    await page.screenshot({ path: `test-results/seat-rail-${v.tag}.png` });

    // A tap opens the seat's facts, which match the line; the same tap closes them.
    const menu = page.getByTestId("player-menu");
    const factsOf = async (id) => {
      const button = seat(id).getByRole("button");
      await button.click();
      await menu.waitFor();
      await sheetAtRest(menu);
      assert.equal(await button.getAttribute("aria-expanded"), "true", `${v.tag}: the tapped seat is expanded`);
      const facts = await menu.getByTestId("menu-facts").locator("dd").allTextContents();
      const labels = await menu.getByTestId("menu-facts").locator("dt").allTextContents();
      const wrapped = await menu.evaluate((el) =>
        [...el.querySelectorAll("dt")].filter((dt) => { const r = document.createRange(); r.selectNodeContents(dt); return r.getBoundingClientRect().height > parseFloat(getComputedStyle(dt).fontSize) * 1.6; }).map((dt) => dt.textContent),
      );
      assert.deepEqual(wrapped, [], `${v.tag}: menu labels wrap`);
      const fits = await menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      });
      assert.ok(fits, `${v.tag}: the facts are inside the viewport`);
      // #3428: on a phone the sheet's backdrop lies over the seat and takes this press, which closes the sheet.
      await button.click({ force: true });
      await menu.waitFor({ state: "detached" });
      return Object.fromEntries(labels.map((l, i) => [l, facts[i]]));
    };
    const aFacts = await factsOf(mid.a);
    const line = (await lines()).find((l) => l.id === `${v.seat}-${mid.a}`);
    const fromLine = [3, 0, Number(line.vp.match(/\d+/)[0])];
    assert.deepEqual([aFacts["Goods"], aFacts["Fortunes"], aFacts["Points"]].map(Number), fromLine, `${v.tag}: facts ${JSON.stringify(aFacts)} match the line`);
    assert.equal(aFacts["Your fortunes"], undefined, `${v.tag}: another seat's facts list no fortunes by kind`);
    const myFacts = await factsOf(mid.me);
    assert.equal(myFacts["Your fortunes"], "wayfarer ×1 · points ×2 (1 new)", `${v.tag}: your facts list your fortunes by kind, got ${JSON.stringify(myFacts)}`);

    // A dropped seat: a visible marker on the line at every size, the word only where it fits, and a fact in its menu.
    await page.evaluate((name) => window.__emberisle.setState({ seats: [{ name, ready: true, host: false, away: true, url: null }] }), await page.evaluate((id) => window.__emberisle.getState().state.players.find((p) => p.id === id).name, mid.b));
    await seat(mid.b).getByTestId("seat-away").waitFor();
    const dropped = (await lines()).find((l) => l.id === `${v.seat}-${mid.b}`);
    assert.ok(dropped.away && dropped.away.w >= 12 && dropped.h <= (v.seat === "rail" ? 52 : 44) && dropped.spill === 0, `${v.tag}: the dropped seat shows a marker ${JSON.stringify(dropped.away)}`);
    noClip(await lines(), "away");
    assert.equal(dropped.away.word, wide, `${v.tag}: the word "Away" shows where the cell is wide ${JSON.stringify(dropped.away)}`);
    assert.ok((await lines()).filter((l) => l.id !== `${v.seat}-${mid.b}`).every((l) => l.away === null), `${v.tag}: no marker on a seated seat`);
    assert.equal((await factsOf(mid.b))["Connection"], "Away", `${v.tag}: the dropped seat's facts say so`);
    await page.evaluate(() => window.__emberisle.setState({ seats: [] }));

    // Nothing in the seats overlaps the menu button or the Watching chip (shown by flagging the store a watcher).
    await page.evaluate(() => window.__emberisle.setState({ spectator: true }));
    await page.getByTestId("watching-badge").waitFor();
    const clash = await page.evaluate((sel) => {
      const r = (el) => el.getBoundingClientRect();
      const chrome = [r(document.querySelector('[aria-label="Table menu"]')), r(document.querySelector('[data-testid="watching-badge"]'))];
      const seats = [...document.querySelectorAll(`[data-testid^="${sel}-p"]`)].map(r);
      const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      return { hits: seats.filter((s) => chrome.some((c) => hit(s, c))).length, inView: seats.every((s) => s.right <= innerWidth && s.left >= 0), badge: chrome[1].width > 0 };
    }, v.seat);
    noClip(await lines(), "watching");
    await page.evaluate(() => window.__emberisle.setState({ spectator: false }));
    assert.ok(clash.badge && clash.hits === 0 && clash.inView, `${v.tag}: seats clear of the menu button and the Watching chip ${JSON.stringify(clash)}`);
    console.log(`${v.tag}: four seats (points ${ls[0].vpFont}px/${ls[0].vpWeight}), the white pill follows the turn, die only in the roll-off, counts only when held, facts on tap (fortunes by kind, dropped seat), clear of the menu and the Watching chip`);
    await ctx.close();
  }
  for (const v of SHORT) await shortWindow(v);
  assert.deepEqual(errors, [], "console errors");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
