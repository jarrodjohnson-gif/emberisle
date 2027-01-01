// Jarrod (playtest): "need some sort of indication on when you are eligible for building something. And a quick reference
// card that in-game board comes with." In hotseat at 1280x720, 390x844 (touch, notch insets) and 844x390 (touch, notch
// insets), with the seat on turn in `main` and its hand crafted through window.__emberisle:
// - each row of the Build list (#1539: Path, Outpost, Stronghold, Fortune, opened from the tray's Build button) reads ready,
//   missing goods or no spot exactly as rules.ts says for that hand (#606: data-build-state ready | missing | nospot; a spot
//   is judged before the hand, so no spot wins over missing goods): COST and the hand give the shortfall, legalRoads /
//   legalSettle / legalCities say whether a spot exists, and the piece supply or the deck says "None left."; only a Ready
//   row is pressable and wears the soft Place or "Buy · N left" pill at its right end (#3294); the others refuse a tap;
// - #3294: a row missing goods marks each missing good with a hollow chip, with the pointer parked at 0,0 (no hover); its
//   "You need …" line is neither danger red nor drawn, and the aria-description names the full shortfall; a blocked row
//   shows every cost chip beside its reason;
// - on a phone (390x844, 360x640, 844x390) each row (and on desktop too) is at least 44 px square, and the bottom stack's content height is
//   at most main's (MAIN_STACK, measured on e61d665 with the same hand) plus 2 px, so the island's hole is no smaller;
// - a build that just became ready pulses the Build button once (class build-ready); one with no spot or none left never
//   does, however the hand changes; under reduced motion the pulse has no
//   animation;
// - #535: a press on a row short of goods arms nothing and sends no move; its "You need …" reason is on screen before the
//   press and stays, inside the list, with the list open; the row stays aria-disabled and focusable, and with the goods it
//   arms; the reason is the only message on screen (the HUD error line stays empty; the alert region and the error cue get
//   the same sentence), and a change of hand takes it down at once;
// - with Path armed, one Escape on the open Costs card closes the card and leaves Path armed;
// - the Costs card opens from the Table menu: one row per build with the COST chips and the price as text for a screen
//   reader, the POINTS lines, the win line; focus
//   lands on Close, Tab stays inside, it lies inside the safe rect, and Escape closes it with the focus back on the menu button;
// - zero console errors.
// Saves test-results/build-ready-390.png and -1280.png (Path Ready, Outpost No spot, Stronghold Missing in one view), build-ready-<size>.png and build-ready-card-<size>.png. Run: npm run build-ready-prove (VITE_PORT, default 8509).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { sheetAtRest } from "./sheet-at-rest.mjs";
import { createServer } from "vite";
import * as types from "../src/lib/game/types.ts";
import { legalCities, legalRoads, legalSettle } from "../src/lib/game/rules.ts";

// A namespace import, so on a main without POINTS the run fails on the table, not at link time.
const { COST, LARGEST_ARMY_MIN, LONGEST_PATH_MIN, POINTS, RESOURCES, RESOURCE_LABEL } = types;
const PORT = Number(process.env.VITE_PORT) || 8509;
const STEP_MS = 30_000;
const VIEWS = [
  { tag: "1280x720", width: 1280, height: 720 },
  { tag: "390x844", width: 390, height: 844, touch: true, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { tag: "360x640", width: 360, height: 640, touch: true },
  { tag: "844x390", width: 844, height: 390, touch: true, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
];
// The bottom stack's scrollHeight on main (813022f, 2026-10-05: hotseat, `main`, the "outpost goods, no spot" hand below,
// an outpost of the seat's own, dice 3+4, no fortunes) and the island hole's bottom inset at 390x844 (`__isle.insets()`).
// The build row may not grow past these on a phone; at 1280x720 the 44 px tiles are 8 px taller than main's 32 px buttons,
// which the review accepted (DESKTOP_GROW). When main's stack changes for another reason (a new row, a banner, the hand),
// re-measure these on main with the same fixture and say so in the PR; do not loosen the margin.
const MAIN_STACK = { "1280x720": 208, "390x844": 352, "360x640": 352, "844x390": 316 };
const DESKTOP_GROW = 8;
const MAIN_HOLE_BOTTOM = 398;
const KINDS = Object.keys(COST);
const NAME = { path: "Path", outpost: "Outpost", stronghold: "Stronghold", card: "Fortune" };
const NONE = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
// Hands and supplies to craft; every expectation below is computed from rules.ts on the state the page then holds.
const HANDS = [
  { name: "empty", hand: NONE },
  { name: "one clay short", hand: { ...NONE, timber: 1, wool: 1, grain: 1, ore: 1 } },
  { name: "path only", hand: { ...NONE, timber: 1, clay: 1, ore: 1 } },
  { name: "outpost goods, no spot", hand: { ...NONE, timber: 1, clay: 1, wool: 1, grain: 1 } },
  { name: "stronghold and fortune", hand: { ...NONE, wool: 1, grain: 4, ore: 3 } },
  { name: "rich, no paths left, deck empty", hand: { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 }, pathsLeft: 0, deckLeft: 0 },
];

// What rules.ts says a build button should read for the seat on turn.
function expected(st) {
  const me = st.players.find((p) => p.id === st.current);
  const left = { path: me.pathsLeft, outpost: me.outpostsLeft, stronghold: me.strongholdsLeft, card: st.deckLeft ?? st.deck.length };
  const spot = {
    path: legalRoads(st, me.id, false).length > 0,
    outpost: legalSettle(st, me.id, false).length > 0,
    stronghold: legalCities(st, me.id).length > 0,
    card: true,
  };
  const out = {};
  for (const k of KINDS) {
    const short = RESOURCES.filter((r) => (COST[k][r] ?? 0) > me.resources[r]).map((r) => [r, COST[k][r] - me.resources[r]]);
    out[k] = left[k] <= 0 ? { state: "blocked", why: "None left" } : !spot[k] ? { state: "blocked", why: "No spot" } : short.length ? { state: "short", short } : { state: "ready" };
  }
  return out;
}

mkdirSync("test-results", { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
let code = 0;
try {
  for (const v of VIEWS) {
    for (const reducedMotion of v.tag === "1280x720" ? ["no-preference", "reduce"] : ["no-preference"]) {
      const tag = `${v.tag}${reducedMotion === "reduce" ? " reduced motion" : ""}`;
      const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch, reducedMotion });
      const page = await ctx.newPage();
      page.setDefaultTimeout(STEP_MS);
      page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
      page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
      if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
      const safe = v.insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.waitForFunction(() => window.__emberisle);
      await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
      await page.waitForFunction(() => window.__emberisle.getState().state);
      await page.mouse.move(0, 0);

      // The seat on turn in `main` with an outpost of its own on a three-hex corner (so a path has edges to grow from), the
      // given hand and supply; returns the state the page now holds, for rules.ts to judge.
      const craft = ({ hand, pathsLeft, deckLeft, phase = "main" }) =>
        page.evaluate(({ hand, pathsLeft, deckLeft, phase }) => {
          const g = window.__emberisle;
          const st = structuredClone(g.getState().state);
          const me = st.players.find((p) => p.id === st.current);
          st.phase = phase;
          st.dice = [3, 4];
          me.resources = { ...hand };
          if (pathsLeft !== undefined) me.pathsLeft = pathsLeft;
          if (deckLeft !== undefined) {
            st.deckLeft = deckLeft;
            st.deck = st.deck.slice(0, deckLeft);
          }
          if (!st.vertices.some((x) => x.building?.playerId === me.id)) st.vertices.find((x) => x.hexes.length === 3).building = { playerId: me.id, kind: "outpost" };
          st.seq += 1;
          g.setState({ state: st, buildMode: "none", error: null });
          return st;
        }, { hand, pathsLeft, deckLeft, phase });
      // #1539: the builds live in the Build list, opened from the tray's Build button; Escape closes it and arms nothing.
      const list = page.getByTestId("build-list");
      const openList = async () => {
        if (await list.count()) return;
        await page.getByTestId("build-open").waitFor();
        if (v.touch) await page.getByTestId("build-open").tap({ force: true });
        else await page.getByTestId("build-open").click({ force: true });
        await list.waitFor();
        await sheetAtRest(list);
      };
      const closeList = async () => {
        if (!(await list.count())) return;
        await page.keyboard.press("Escape");
        await list.waitFor({ state: "detached" });
      };
      const BLOCKED = { "None left": { path: "None left.", outpost: "None left.", stronghold: "None left.", card: "The deck is empty." }, "No spot": { path: "No free spot.", outpost: "No free spot. Build a path first.", stronghold: "No outposts to upgrade." } };
      const readRow = () =>
        page.evaluate((KINDS) =>
          Object.fromEntries(
            KINDS.map((k) => {
              const b = document.querySelector(`[data-testid="build-${k}"]`);
              const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
              // #3294: what a cost chip draws, not what it says it is. Seen: visible at full opacity, a box, and an icon unlike its fill.
              // Hollow: also white inside a solid coloured inset edge of 1 px or more. Filled: a solid fill that is not white.
              const WHITE = "rgb(255, 255, 255)";
              const seen = (c) => {
                const shows = (el, min) => !!el && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width >= min && el.getBoundingClientRect().height >= min;
                const icon = c.querySelector("svg");
                return shows(c, 20) && getComputedStyle(c).opacity === "1" && shows(icon, 16) && getComputedStyle(icon).color !== getComputedStyle(c).backgroundColor;
              };
              // The edge and the icon are the good's own colour (--sym, hand-motion.css): a pale edge on white is a chip nobody can see.
              const SYM = { timber: "rgb(47, 106, 79)", clay: "rgb(184, 83, 61)", wool: "rgb(97, 119, 68)", grain: "rgb(140, 114, 45)", ore: "rgb(99, 116, 138)" };
              const inGood = (c) => { const want = SYM[c.dataset.testid.split("-")[2]]; return getComputedStyle(c).boxShadow.startsWith(want) && getComputedStyle(c.querySelector("svg")).color === want; };
              const isHollow = (c) => seen(c) && inGood(c) && getComputedStyle(c).backgroundColor === WHITE && /^rgb\((?!255, 255, 255)[^)]*\) 0px 0px 0px [1-9][\d.]*px inset$/.test(getComputedStyle(c).boxShadow);
              const isFilled = (c) => seen(c) && getComputedStyle(c).backgroundColor.startsWith("rgb(") && getComputedStyle(c).backgroundColor !== WHITE;
              return [
                k,
                {
                  state: b.dataset.build,
                  disabled: b.getAttribute("aria-disabled") === "true",
                  description: b.getAttribute("aria-description"),
                  text: b.textContent.replace(/\s+/g, " ").trim(),
                  dot: !!b.querySelector(".build-pill"),
                  buildState: b.dataset.buildState,
                  fill: b.querySelector(".build-pill") ? getComputedStyle(b.querySelector(".build-pill")).backgroundColor : null,
                  outline: b.querySelector(".build-pill")?.textContent.trim() ?? null,
                  badge: (() => {
                    const m = b.querySelector(".build-pill");
                    if (!m) return null;
                    const r = m.getBoundingClientRect();
                    const t = b.getBoundingClientRect();
                    return { w: m.offsetWidth, h: m.offsetHeight, cx: r.right - t.right, cy: r.top + r.height / 2 - (t.top + t.height / 2) };
                  })(),
                  chips: b.querySelectorAll(`[data-testid^="cost-${k}-"]`).length,
                  ringed: (() => { const w = b.querySelector(`[data-testid="build-why-${k}"]`); return w ? getComputedStyle(w).color : null; })(),
                  // #3294: the goods the row draws as hollow chips and those it marks as short, each chip it draws with its count,
                  // and whether the "You need" line takes room on screen.
                  hollow: [...b.querySelectorAll(`[data-testid^="cost-${k}-"]`)].filter(isHollow).map((c) => c.dataset.testid.split("-")[2]),
                  marked: [...b.querySelectorAll(`[data-testid^="cost-${k}-"][data-have="false"]`)].map((c) => c.dataset.testid.split("-")[2]),
                  shown: [...b.querySelectorAll(`[data-testid^="cost-${k}-"]`)].filter((c) => isHollow(c) || isFilled(c)).map((c) => `${c.dataset.testid.split("-")[2]} ${c.textContent.trim()}`.trim()),
                  whyDrawn: (() => { const w = b.querySelector(`[data-testid="build-why-${k}"]`)?.getBoundingClientRect(); return !!w && w.width > 1 && w.height > 1; })(),
                  pulse: b.classList.contains("build-ready"),
                  animation: getComputedStyle(b).animationName,
                  marks: [...b.querySelectorAll(`[data-testid="build-why-${k}"]`)].map((el) => ({
                    text: el.textContent.trim(),
                    visible: visible(el),
                    opacity: Number(getComputedStyle(el).opacity),
                    hover: el.matches(":hover") || b.matches(":hover"),
                  })),
                  // As far as it shows past the stack, which scrolls on a sideways phone (as hud-safe-area-prove measures).
                  rect: (() => {
                    const r = b.getBoundingClientRect();
                    const s = b.closest(".overflow-y-auto")?.getBoundingClientRect() ?? r;
                    return { height: r.height, width: r.width, left: Math.max(r.left, s.left), top: Math.max(r.top, s.top), right: Math.min(r.right, s.right), bottom: Math.min(r.bottom, s.bottom) };
                  })(),
                },
              ];
            }),
          ), KINDS);

      let shots = 0;
      for (const h of HANDS) {
        const st = await craft(h);
        const want = expected(st);
        await openList();
        await page.getByTestId("build-card").waitFor();
        // Software GL can hold a frame long enough that two crafted hands land in one React commit: wait for the row to show
        // this hand (a wrong expectation still gets the assertions' detail below).
        await page
          .waitForFunction((want) => Object.entries(want).every(([k, w]) => document.querySelector(`[data-testid="build-${k}"]`)?.dataset.build === w.state), want, { timeout: 10_000 })
          .catch(() => {});
        // Under touch emulation the last hand's tap on the Stronghold chip leaves it :hover until the next tap lands somewhere
        // else (a mouse move does not always clear it); the tap goes to the page corner, which is inset or margin on every
        // phone size here. The frame that clears :hover can still lag on software GL, so wait for it.
        if (v.touch) await page.touchscreen.tap(2, 2);
        else await page.mouse.move(0, 0);
        await page.waitForFunction(() => !document.querySelector("[data-build-state]:hover"), null, { timeout: 5_000 }).catch(() => {});
        // That corner tap lands on the Build list's backdrop, which closes the list: open it again to read the rows.
        await openList();
        // The pill shows with the row's state; read it once it has landed.
        await page
          .waitForFunction(() => [...document.querySelectorAll("[data-build-state]")].every((b) => !!b.querySelector(".build-pill") === (b.dataset.buildState === "ready")), null, { timeout: 5_000 })
          .catch(() => {});
        const row = await readRow();
        for (const k of KINDS) {
          const w = want[k];
          const r = row[k];
          const at = `${tag} · ${h.name} · ${k}`;
          assert.equal(r.state, w.state, `${at}: reads ${r.state} (${r.text}), rules say ${w.state} ${JSON.stringify(w)}`);
          assert.equal(r.disabled, w.state !== "ready", `${at}: aria-disabled`);
          assert.equal(r.dot, w.state === "ready", `${at}: the Place or Buy pill`);
          assert.equal(r.buildState, { ready: "ready", short: "missing", blocked: "nospot" }[w.state], `${at}: data-build-state ${r.buildState}`);
          if (w.state === "ready") {
            assert.equal(r.fill, "rgb(233, 240, 238)", `${at}: soft pill fill ${r.fill}`);
            assert.equal(r.outline, k === "card" ? `Buy · ${st.deckLeft ?? st.deck.length} left` : "Place", `${at}: pill text ${r.outline}`);
            assert.ok(r.badge.h >= 24 && Math.abs(r.badge.cx) <= 1 && Math.abs(r.badge.cy) <= 2, `${at}: the pill sits at the row's right end, centred ${JSON.stringify(r.badge)}`);
          } else assert.equal(r.fill, null, `${at}: only Ready has a pill`);
          if (w.state === "blocked") {
            assert.equal(r.marks[0]?.text, BLOCKED[w.why][k], `${at}: says "${BLOCKED[w.why][k]}" (${r.text})`);
            assert.deepEqual(r.shown, RESOURCES.filter((res) => COST[k][res]).map((res) => `${res} ${COST[k][res] > 1 ? COST[k][res] : ""}`.trim()), `${at}: a blocked build shows every cost chip beside its reason`);
          } else if (w.state === "short") {
            // #606: every lacking good is ringed and carries its own "−N", on screen with no hover.
            assert.deepEqual(r.marks.map((m) => m.text), [`You need ${w.short.map(([res, n]) => `${n} more ${RESOURCE_LABEL[res].toLowerCase()}`).join(" and ")}`], `${at}: the row names the shortfall ${JSON.stringify(r.marks)}`);
            assert.deepEqual({ hollow: r.hollow, marked: r.marked, red: r.ringed === "rgb(179, 38, 30)", drawn: r.whyDrawn }, { hollow: w.short.map(([res]) => res), marked: w.short.map(([res]) => res), red: false, drawn: false }, `${at}: each missing good is a hollow chip, and the "You need" line is neither danger red nor drawn ${JSON.stringify([r.hollow, r.marked, r.ringed, r.whyDrawn])}`);
            for (const m of r.marks) {
              assert.ok(m.visible && !m.hover, `${at}: the shortfall is on screen with no hover ${JSON.stringify(m)}`);
              assert.equal(m.opacity, 1, `${at}: the "You need" line is at full strength`);
            }
            for (const [res, n] of w.short) assert.match(r.description, new RegExp(`${n} more ${RESOURCE_LABEL[res].toLowerCase()}`), `${at}: aria-description names the shortfall (${r.description})`);
          } else {
            assert.ok(r.marks.length === 0 && r.chips > 0, `${at}: no reason, the cost chips, on a ready build`);
            assert.match(r.description, / · (Place|Buy, \d+ left)$/, `${at}: aria-description says Place or Buy (${r.description})`);
          }
          // The 44 px touch target (docs/design/polish.md) and the safe area.
          const { rect } = r;
          assert.ok(rect.height >= 44 && rect.width >= 44, `${at}: ${rect.height} px tall`);
          assert.ok(rect.left >= safe.left && rect.right <= v.width - safe.right && rect.top >= safe.top && rect.bottom <= v.height - safe.bottom, `${at}: inside the safe rect ${JSON.stringify(rect)}`);
        }
        // The build row has not grown: the stack's content is no taller than on main, and the island's hole no smaller.
        if (h.name === "outpost goods, no spot") {
          await closeList();
          const fit = await page.evaluate(() => ({
            stack: document.querySelector("[data-hud-stack]").scrollHeight,
            holeBottom: window.__isle.insets().bottom,
          }));
          const allow = MAIN_STACK[v.tag] + (v.touch ? 0 : DESKTOP_GROW) + 2;
          assert.ok(fit.stack <= allow, `${tag}: the stack is ${fit.stack} px tall, main's ${MAIN_STACK[v.tag]} (allowed ${allow})`);
          if (v.tag === "390x844") assert.ok(fit.holeBottom <= MAIN_HOLE_BOTTOM + 2, `${tag}: the island hole's bottom inset is ${fit.holeBottom}, main's ${MAIN_HOLE_BOTTOM}`);
          console.log(`${tag}: stack ${fit.stack} px (main ${MAIN_STACK[v.tag]}), hole bottom ${fit.holeBottom}`);
          await openList();
        }
        // A ready build arms on a press, a short or blocked one refuses.
        for (const k of ["path", "outpost", "stronghold"]) {
          await openList();
          const b = page.getByTestId(`build-${k}`);
          // aria-disabled, which Playwright reads as not enabled, is the point: the press itself must refuse.
          if (v.touch) await b.tap({ force: true });
          else await b.click({ force: true });
          const mode = await page.evaluate(() => window.__emberisle.getState().buildMode);
          assert.equal(mode, want[k].state === "ready" ? k : "none", `${tag} · ${h.name}: pressing ${k} (${want[k].state}) armed ${mode}`);
          if (mode !== "none") await page.evaluate(() => window.__emberisle.getState().setBuildMode("none"));
        }
        await openList();
        // #606: one chip in each state on one table (Path Ready, Outpost No spot, Stronghold Missing).
        if (reducedMotion === "no-preference" && h.name === "path only" && (v.tag === "390x844" || v.tag === "1280x720")) {
          assert.deepEqual(KINDS.slice(0, 3).map((k) => want[k].state), ["ready", "blocked", "short"], `${tag}: the screenshot hand shows all three states`);
          await page.screenshot({ path: `test-results/build-ready-${v.tag.split("x")[0]}.png` });
        }
        if (reducedMotion === "no-preference" && shots++ < 2) await page.screenshot({ path: `test-results/build-ready-${v.tag}${shots > 1 ? "-b" : ""}.png` });
      }

      // The pulse: from nothing to a path's goods, the Path button alone gets the build-ready class; under reduced motion the
      // class is on but no animation runs. #2269: the class lasts one 320 ms animation (400 ms under reduced motion), shorter
      // than two round trips on a slow runner, so a MutationObserver installed before the hand changes records each gain and
      // loss of the class on every build-* control, with performance.now() and the computed animation at the gain. The checks
      // read that record, not the live class (animationstart is flaky under software GL).
      const watchPulse = () => page.evaluate(() => {
        window.__pulseObs?.disconnect();
        const log = (window.__pulseLog = []);
        window.__pulseFrom = performance.now();
        const note = (el) => {
          const id = el.dataset?.testid;
          if (!id?.startsWith("build-")) return;
          const on = el.classList.contains("build-ready");
          if ((log.findLast((e) => e.id === id)?.on ?? false) === on) return;
          log.push({ id, on, t: performance.now(), animation: on ? getComputedStyle(el).animationName : null });
        };
        window.__pulseObs = new MutationObserver((ms) => {
          for (const m of ms) {
            if (m.type === "attributes") note(m.target);
            else for (const n of m.addedNodes) if (n.nodeType === 1) [n, ...n.querySelectorAll("[data-testid]")].forEach(note);
          }
        });
        window.__pulseObs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["class"] });
      });
      // Up to 3 s for the first recorded gain; with none, the check below names the failure instead of a wait timing out.
      const awaitPulse = () => page.waitForFunction(() => window.__pulseLog.some((e) => e.on) || performance.now() - window.__pulseFrom > 3000);
      const pulseLog = () => page.evaluate(() => window.__pulseLog);
      // Every build-* control that gained the class since watchPulse, as "open" for build-open.
      const classed = async () => [...new Set((await pulseLog()).filter((e) => e.on).map((e) => e.id.slice("build-".length)))];
      await craft({ hand: NONE, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]').dataset.build === "short");
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]').classList.contains("build-ready"));
      await watchPulse();
      await craft({ hand: { ...NONE, timber: 1, clay: 1 }, pathsLeft: 5, deckLeft: 5 });
      await awaitPulse();
      if (reducedMotion === "reduce") {
        assert.deepEqual(await classed(), ["open"], `${tag}: under reduced motion the newly payable Path still marks the Build button`);
        const still = (await pulseLog()).find((e) => e.id === "build-open" && e.on)?.animation;
        assert.equal(still, "none", `${tag}: the pulse is marked but runs no animation (${still})`);
      } else {
        assert.deepEqual(await classed(), ["open"], `${tag}: the newly payable Path pulses the Build button`);
      }
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]').classList.contains("build-ready"));
      // A roll: the row is not up in the roll phase and the goods come with main; that makes the Path newly payable too.
      await craft({ hand: NONE, pathsLeft: 5, deckLeft: 5, phase: "roll" });
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]') && window.__emberisle.getState().state.phase === "roll");
      await page.waitForTimeout(300);
      await watchPulse();
      await craft({ hand: { ...NONE, timber: 1, clay: 1 }, pathsLeft: 5, deckLeft: 5, phase: "main" });
      await awaitPulse();
      assert.deepEqual(await classed(), ["open"], `${tag}: the goods a roll brings pulse the Build button`);
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]').classList.contains("build-ready"));
      const pulsed = { animation: reducedMotion === "reduce" ? "none" : "build-ready" };
      // From nothing to everything: Path, Stronghold and Fortune become ready and pulse; Outpost, affordable with no spot, does not.
      await openList();
      await craft({ hand: NONE, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]').dataset.build === "short");
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]').classList.contains("build-ready"));
      await watchPulse();
      await craft({ hand: { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 }, pathsLeft: 5, deckLeft: 5 });
      await awaitPulse();
      const rich = {
        outpost: await page.evaluate(() => document.querySelector('[data-testid="build-outpost"]').dataset.build),
        classes: await classed(),
      };
      assert.equal(rich.outpost, "blocked", `${tag}: Outpost reads No spot with a full hand`);
      assert.deepEqual(rich.classes, ["open"], `${tag}: the ready builds pulse the Build button`);
      // The pulse clears on its own (reduced motion has no animationend to clear it).
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]').classList.contains("build-ready"));
      // A build with no spot never pulses, however the hand changes: with a path already payable, the goods for an Outpost
      // arrive, the Outpost reads blocked, and the Build button gets no pulse for 800 ms.
      await craft({ hand: { ...NONE, timber: 1, clay: 1 }, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]').dataset.build === "ready");
      await page.waitForFunction(() => !document.querySelector('[data-testid="build-open"]').classList.contains("build-ready"));
      await page.evaluate(() => {
        window.__noSpotPulse = false;
        const b = document.querySelector('[data-testid="build-open"]');
        new MutationObserver(() => { if (b.classList.contains("build-ready")) window.__noSpotPulse = true; }).observe(b, { attributes: true, attributeFilter: ["class"] });
      });
      await craft({ hand: { ...NONE, timber: 1, clay: 1, wool: 1, grain: 1 }, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => document.querySelector('[data-testid="build-outpost"]').dataset.build === "blocked");
      await page.waitForTimeout(800);
      assert.equal(await page.evaluate(() => window.__noSpotPulse), false, `${tag}: an Outpost that becomes affordable with no free spot does not pulse the Build button`);

      // #535 (A-1): a tap on a build the hand cannot pay for hangs "Need ..." above it for 1.6 s, worded from COST and the hand.
      // It is up within 300 ms of the pointer going down, gone by 2 s, and arms nothing and sends nothing; the button stays
      // aria-disabled and focusable; once the goods come (no reload) the same tap arms the build and shows no hint.
      // Review: the chip is the only line on screen. The error cue and the screen reader still get the full sentence ("Need 1
      // more clay"), so the HUD's error line stays empty and the alert region says it.
      const hintFor = (hand, k) => `You need ${RESOURCES.filter((r) => (COST[k][r] ?? 0) > hand[r]).map((r) => `${COST[k][r] - hand[r]} more ${RESOURCE_LABEL[r].toLowerCase()}`).join(" and ")}`;
      const saidFor = (hand, k) => `You need ${RESOURCES.filter((r) => (COST[k][r] ?? 0) > hand[r]).map((r) => `${COST[k][r] - hand[r]} more ${RESOURCE_LABEL[r].toLowerCase()}`).join(" and ")}`;
      // #1539: the reason is on the open Build list's row before the press, and the press leaves it there.
      const tapHint = async (k) => {
        await openList();
        await page.evaluate((k) => {
          const b = document.querySelector(`[data-testid="build-${k}"]`);
          window.__hintWatch?.disconnect();
          window.__hintProbe = { down: 0, shown: 0, gone: 0, text: "", seq: window.__emberisle.getState().state.seq, errSeq: window.__emberisle.getState().errorSeq };
          b.addEventListener("pointerdown", () => (window.__hintProbe.down = performance.now()), { once: true, capture: true });
          const look = () => {
            const el = document.querySelector(`[data-testid="build-why-${k}"]`);
            const p = window.__hintProbe;
            if (el && !p.shown) {
              p.shown = performance.now();
              p.text = el.textContent.trim();
            }
            if (!el && p.shown && !p.gone) p.gone = performance.now();
          };
          look();
          window.__hintWatch = new MutationObserver(look);
          window.__hintWatch.observe(document.body, { childList: true, subtree: true, characterData: true });
        }, k);
        const b = page.getByTestId(`build-${k}`);
        if (v.touch) await b.tap({ force: true });
        else await b.click({ force: true });
        // Read what the press left: where the reason sits, what else is on screen, and what the alert region holds.
        await page.evaluate((k) => {
          const p = window.__hintProbe;
          const el = document.querySelector(`[data-testid="build-why-${k}"]`);
          if (!el) return;
          const r = el.getBoundingClientRect();
          const s = el.closest('[data-testid="build-list"]').getBoundingClientRect();
          p.rect = { left: r.left, right: r.right, top: r.top, bottom: r.bottom, stackLeft: s.left, stackRight: s.right, innerWidth, innerHeight };
          const said = document.querySelector('[data-testid="announce-error"]').textContent.trim();
          p.said = said;
          p.errSeqNow = window.__emberisle.getState().errorSeq;
          p.stateError = window.__emberisle.getState().error;
          p.visibleLines = [...document.querySelectorAll("span")].filter((x) => x.textContent.trim() === said && !x.closest('[data-testid="announce-error"]') && !x.matches(`[data-testid="build-why-${k}"]`)).length;
        }, k);
      };
      for (const [name, hand, k] of [
        ["one good", { ...NONE, timber: 1 }, "path"],
        ["two goods", { ...NONE, wool: 1, grain: 1, ore: 1 }, "stronghold"],
        // The last row of the list.
        ["last tile", { ...NONE, timber: 1 }, "card"],
      ]) {
        await craft({ hand, pathsLeft: 5, deckLeft: 5 });
        await openList();
        await page.waitForFunction((k) => document.querySelector(`[data-testid="build-${k}"]`)?.dataset.build === "short", k);
        await tapHint(k);
        await page.waitForTimeout(2000);
        const probe = await page.evaluate(() => ({ ...window.__hintProbe, mode: window.__emberisle.getState().buildMode, seqNow: window.__emberisle.getState().state.seq, pending: window.__emberisle.getState().pendingPlace, open: !!document.querySelector('[data-testid="build-list"]') }));
        const at = `${tag} · ${name} · ${k}`;
        assert.equal(probe.text, hintFor(hand, k), `${at}: the row names the missing goods from COST`);
        assert.ok(probe.shown && probe.shown <= probe.down, `${at}: the reason is on screen before the press (shown ${Math.round(probe.shown)}, press ${Math.round(probe.down)})`);
        assert.ok(!probe.gone && probe.open, `${at}: 2 s after the press the reason is still on screen and the list is open`);
        const { rect } = probe;
        assert.ok(rect.left >= rect.stackLeft - 0.5 && rect.right <= rect.stackRight + 0.5 && rect.top >= 0 && rect.left >= 0 && rect.right <= rect.innerWidth && rect.bottom <= rect.innerHeight, `${at}: the reason is on screen and inside the Build list ${JSON.stringify(rect)}`);
        assert.equal(probe.said, saidFor(hand, k), `${at}: the screen reader gets the full sentence`);
        assert.equal(probe.errSeqNow, probe.errSeq + 1, `${at}: the error cue fired once (errorSeq)`);
        assert.equal(probe.stateError, null, `${at}: no error line is set for the HUD`);
        assert.equal(probe.visibleLines, 0, `${at}: the row's reason is the only message on screen, no HUD error line`);
        assert.equal(probe.mode, "none", `${at}: nothing is armed`);
        assert.equal(probe.pending, null, `${at}: no placement is pending`);
        assert.equal(probe.seqNow, probe.seq, `${at}: no move was sent`);
        const btn = await page.getByTestId(`build-${k}`).evaluate((el) => ({ aria: el.getAttribute("aria-disabled"), tab: el.tabIndex, disabled: el.disabled }));
        assert.deepEqual(btn, { aria: "true", tab: 0, disabled: false }, `${at}: still aria-disabled and focusable`);
      }
      // Review: the reason names what is missing for this hand. When the hand changes under it (a trade, a steal) it goes
      // with the change; with the clay in hand Path reads Ready and no reason is on its row.
      await craft({ hand: { ...NONE, timber: 1 }, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]').dataset.build === "short");
      await tapHint("path");
      await page.waitForFunction(() => window.__hintProbe.shown, null, { timeout: 4_000 });
      await page.evaluate(() => (window.__hintProbe.shown = performance.now()));
      await craft({ hand: { ...NONE, timber: 1, clay: 1 }, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => window.__hintProbe.gone, null, { timeout: 4_000 });
      const stale = await page.evaluate(() => ({ lived: window.__hintProbe.gone - window.__hintProbe.shown, ready: document.querySelector('[data-testid="build-path"]').dataset.build, chip: document.querySelectorAll('[data-testid="build-why-path"]').length }));
      assert.ok(stale.lived < 1400, `${tag}: the reason lived ${Math.round(stale.lived)} ms after the clay came, it should go with the hand`);
      assert.deepEqual({ ready: stale.ready, chip: stale.chip }, { ready: "ready", chip: 0 }, `${tag}: Path reads Ready with no reason on its row`);
      // The goods come with no reload: the same press now arms Path, and its row showed no reason.
      await craft({ hand: { ...NONE, timber: 1, clay: 1 }, pathsLeft: 5, deckLeft: 5 });
      await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]').dataset.build === "ready");
      const reasonOnReady = await page.getByTestId("build-why-path").count();
      if (v.touch) await page.getByTestId("build-path").tap({ force: true });
      else await page.getByTestId("build-path").click({ force: true });
      assert.equal(await page.evaluate(() => window.__emberisle.getState().buildMode), "path", `${tag}: with the clay in hand the tap arms Path`);
      assert.equal(reasonOnReady, 0, `${tag}: a ready build shows no reason`);
      await page.evaluate(() => window.__emberisle.getState().setBuildMode("none"));

      // The Costs card from the Table menu, with Path armed underneath: one Escape closes the card alone.
      await page.evaluate(() => window.__emberisle.getState().setBuildMode("path"));
      const trigger = page.getByRole("button", { name: "Table menu" });
      await trigger.click();
      await page.getByRole("dialog", { name: "Table menu" }).getByRole("button", { name: "Costs" }).click();
      const card = page.getByRole("dialog", { name: "Costs" });
      await card.waitFor();
      await sheetAtRest(card);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Close", `${tag}: focus lands on Close`);
      for (const k of KINDS) {
        const chips = await card.getByTestId(`cost-row-${k}`).evaluate((row) => [...row.querySelectorAll("[data-testid^=cost-]")].map((c) => [c.dataset.testid.split("-")[2], c.textContent.trim()]));
        assert.deepEqual(Object.fromEntries(chips), Object.fromEntries(RESOURCES.filter((r) => COST[k][r]).map((r) => [r, COST[k][r] > 1 ? String(COST[k][r]) : ""])), `${tag}: the ${k} row shows COST.${k} (a chip alone is one)`);
        // What a screen reader gets: the piece and its price as words (the chips are aria-hidden).
        const spoken = await card.getByTestId(`cost-row-${k}`).evaluate((row) => [...row.querySelectorAll(":scope > :not([aria-hidden])")].map((el) => el.textContent.trim()).join(" "));
        assert.equal(spoken, `${NAME[k]} · ${RESOURCES.filter((r) => COST[k][r]).map((r) => `${COST[k][r]} ${RESOURCE_LABEL[r].toLowerCase()}`).join(", ")}`, `${tag}: the ${k} row reads its price aloud`);
      }
      const worth = await card.getByTestId("worth-row").evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent.trim())));
      assert.deepEqual(
        worth,
        [
          ["Outpost", String(POINTS.outpost)],
          ["Stronghold", String(POINTS.stronghold)],
          [`Longest path (${LONGEST_PATH_MIN}+)`, String(POINTS.longestPath)],
          [`Largest army (${LARGEST_ARMY_MIN} wayfarers)`, String(POINTS.largestArmy)],
          ["Points fortune, hidden", String(POINTS.pointsFortune)],
        ],
        `${tag}: the worth lines come from POINTS`,
      );
      assert.match(await card.innerText(), new RegExp(`${POINTS.win} points`), `${tag}: the win line`);
      const box = await card.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, scrolls: el.scrollHeight > el.clientHeight + 1 };
      });
      assert.ok(box.left >= safe.left && box.right <= v.width - safe.right && box.top >= safe.top && box.bottom <= v.height - safe.bottom, `${tag}: the card is inside the safe rect ${JSON.stringify(box)}`);
      assert.ok(!box.scrolls, `${tag}: the card fits without scrolling`);
      await page.keyboard.press("Tab");
      assert.ok(await card.evaluate((el) => el.contains(document.activeElement)), `${tag}: Tab stays inside the card`);
      if (reducedMotion === "no-preference") await page.screenshot({ path: `test-results/build-ready-card-${v.tag}.png` });
      await page.keyboard.press("Escape");
      await card.waitFor({ state: "detached" });
      assert.ok(await trigger.evaluate((el) => document.activeElement === el), `${tag}: Escape returns the focus to the menu button`);
      assert.equal(await page.evaluate(() => window.__emberisle.getState().buildMode), "path", `${tag}: one Escape closed the card and left Path armed`);
      await page.evaluate(() => window.__emberisle.getState().setBuildMode("none"));
      console.log(`${tag}: ${HANDS.length} hands read as rules.ts says; shortfall reasons visible without hover; pulse ${pulsed.animation}; Costs card opens, fits, traps focus, closes on Escape`);
      await ctx.close();
    }
  }
  assert.deepEqual(errors, [], "console errors");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
