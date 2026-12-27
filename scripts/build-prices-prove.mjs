// #3294: the Build sheet always shows what each thing costs. A practice game (you and three bots, the setup played through
// rules.ts, your `main` phase) at 390x844, 844x390 and 320x568, all touch, with your hand crafted through window.__emberisle.
// What each row should show is worked out from COST and the hand; nothing is copied from the page.
// 1. No goods: every row shows one chip per good of its price, each hollow, and no text in danger red.
// 2. A path's goods only: Path's chips are filled and it has the Place pill; Stronghold's chips are hollow.
// 3. One of two goods: Path shows one filled chip and one hollow chip, and its "You need ..." sentence is off screen but
//    still in the row's aria-description.
// 4. Outpost with no free spot shows its price beside its reason, in the quiet grey, at 4.5:1 on the sheet. So do the
//    "None left." rows and the empty deck.
// 5. Every pill has the soft fill with a thin ink edge, never the primary ink fill. A hollow chip is white, with its edge and its icon at 3:1 or more
//    against both the chip and the sheet, and its count at 4.5:1. A filled chip is the good's own fill.
// 6. Each row is one button, with nothing else to press inside it, at least 44 px tall and wide.
// Also: a tap on a ready row arms it and closes the sheet, a tap on a short row arms nothing and leaves the sheet open;
// nothing sticks out of a row sideways, at 100% text and at 200% on the 320 px phone; at 844x390 the four rows fit with no
// scroll; zero console errors.
// Saves test-results/build-prices-<size>-<hand>.png. Run: npm run build-prices-prove (VITE_PORT, default 8294).
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import * as types from "../src/lib/game/types.ts";

const { COST, RESOURCES, RESOURCE_LABEL } = types;
const PORT = Number(process.env.VITE_PORT) || 8294;
const STEP_MS = 30_000;
const VIEWS = [
  { tag: "390x844", width: 390, height: 844 },
  { tag: "844x390", width: 844, height: 390 },
  { tag: "320x568", width: 320, height: 568 },
];
const KINDS = Object.keys(COST);
const NAME = { path: "Path", outpost: "Outpost", stronghold: "Stronghold", card: "Fortune" };
const NONE = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 };
const RICH = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
// The hands. `left` empties a supply; `blocked` names the reason each blocked row must show.
const HANDS = [
  { name: "no goods", hand: NONE, blocked: { outpost: "No free spot. Build a path first." } },
  { name: "a path's goods", hand: { ...NONE, timber: 1, clay: 1 }, blocked: { outpost: "No free spot. Build a path first." } },
  { name: "one of two", hand: { ...NONE, timber: 1, grain: COST.stronghold.grain }, blocked: { outpost: "No free spot. Build a path first." } },
  { name: "rich", hand: RICH, blocked: { outpost: "No free spot. Build a path first." } },
  { name: "rich, none left", hand: RICH, left: { pathsLeft: 0, strongholdsLeft: 0, deckLeft: 0 }, blocked: { path: "None left.", outpost: "No free spot. Build a path first.", stronghold: "None left.", card: "The deck is empty." } },
];
const SOFT = [233, 240, 238]; // #e9f0ee, the tray's soft button fill (styles.css, .hud-tray .hud-actions > button)
const PRIMARY = [31, 61, 59]; // #1f3d3b, the tray's primary fill
const WHITE = [255, 255, 255];
// The costs the checks below lean on, so a change to COST fails here and not silently.
if (JSON.stringify(COST.path) !== JSON.stringify({ timber: 1, clay: 1 }) || !(COST.stronghold.grain > 1 && COST.stronghold.ore > 1)) throw new Error(`COST changed: ${JSON.stringify(COST)}`);

const lum = ([r, g, b]) => [r, g, b].map((c) => c / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
const same = (a, b) => !!a && !!b && a.every((c, i) => c === b[i]);
const goods = (k) => RESOURCES.filter((r) => COST[k][r]);

mkdirSync("test-results", { recursive: true });
let oks = 0;
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (ok) oks++;
  else fails.push(name);
};

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// Everything the checks read from the open sheet, in one pass.
const read = (page) =>
  page.evaluate((KINDS) => {
    // A computed colour as [r, g, b, a], whatever notation the browser hands back.
    const px = (css) => {
      const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      c.clearRect(0, 0, 1, 1);
      c.fillStyle = "rgba(0, 0, 0, 0)";
      c.fillStyle = css;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data];
    };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    };
    const list = document.querySelector('[data-testid="build-list"]');
    const ul = list.querySelector("ul");
    const danger = px(getComputedStyle(document.documentElement).getPropertyValue("--color-danger").trim());
    // Text a player can see in the sheet: a text node whose own box is more than a pixel each way.
    const red = [];
    const walker = document.createTreeWalker(list, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!n.textContent.trim() || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue;
      if (px(getComputedStyle(el).color).slice(0, 3).join() === danger.slice(0, 3).join()) red.push(n.textContent.trim());
    }
    const rows = Object.fromEntries(
      KINDS.map((k) => {
        const b = list.querySelector(`[data-testid="build-${k}"]`);
        const why = b.querySelector(`[data-testid="build-why-${k}"]`);
        const pill = b.querySelector(".build-pill");
        return [
          k,
          {
            tag: b.tagName,
            alone: b.parentElement.children.length === 1 && b.parentElement.tagName === "LI",
            inside: b.querySelectorAll("button, a, input, select, textarea, [role='button'], [tabindex]").length,
            box: box(b),
            build: b.dataset.build,
            disabled: b.getAttribute("aria-disabled") === "true",
            description: b.getAttribute("aria-description"),
            chips: [...b.querySelectorAll(`[data-testid^="cost-${k}-"]`)].map((c) => {
              const cs = getComputedStyle(c);
              const icon = c.querySelector("svg");
              const shows = (el, min) => !!el && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width >= min && el.getBoundingClientRect().height >= min;
              return {
                shown: shows(c, 20) && cs.opacity === "1" && shows(icon, 16),
                good: c.dataset.testid.slice(`cost-${k}-`.length),
                have: c.dataset.have ?? null,
                text: c.textContent.trim(),
                fill: px(cs.backgroundColor),
                ink: px(cs.color),
                edge: /inset/.test(cs.boxShadow) ? px(cs.boxShadow.match(/^(rgba?\([^)]*\)|color\([^)]*\)|#\w+)/)?.[1] ?? "transparent") : null,
                edgeWidth: /inset/.test(cs.boxShadow) ? parseFloat(cs.boxShadow.replace(/^(rgba?\([^)]*\)|color\([^)]*\)|#\w+)/, "").trim().split(/\s+/)[3]) : 0,
                icon: icon ? px(getComputedStyle(icon).color) : null,
                iconBox: icon ? box(icon) : null,
                box: box(c),
              };
            }),
            pill: pill
              ? {
                  text: pill.textContent.trim(),
                  fill: px(getComputedStyle(pill).backgroundColor),
                  ink: px(getComputedStyle(pill).color),
                  edge: /inset/.test(getComputedStyle(pill).boxShadow) ? px(getComputedStyle(pill).boxShadow.match(/^(rgba?\([^)]*\)|color\([^)]*\)|#\w+)/)?.[1] ?? "transparent") : null,
                  edgeWidth: /inset/.test(getComputedStyle(pill).boxShadow) ? parseFloat(getComputedStyle(pill).boxShadow.replace(/^(rgba?\([^)]*\)|color\([^)]*\)|#\w+)/, "").trim().split(/\s+/)[3]) : 0,
                  box: box(pill),
                }
              : null,
            why: why ? { text: why.textContent.trim(), ink: px(getComputedStyle(why).color), size: parseFloat(getComputedStyle(why).fontSize), box: box(why) } : null,
          },
        ];
      }),
    );
    return { rows, red, sheet: px(getComputedStyle(list).backgroundColor), list: box(list), ul: { clientWidth: ul.clientWidth, scrollWidth: ul.scrollWidth, clientHeight: ul.clientHeight, scrollHeight: ul.scrollHeight }, muted: px(getComputedStyle(document.documentElement).getPropertyValue("--color-muted").trim()) };
  }, KINDS);

const errors = [];
try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    page.setDefaultTimeout(STEP_MS);
    page.on("console", (m) => m.type() === "error" && errors.push(`${v.tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${v.tag}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    // A practice game after its setup: every seat places two outposts and two paths through rules.ts, then it is your turn.
    const table = await page.evaluate(async () => {
      const game = window.__emberisle;
      const { createGame } = await import("/src/lib/game/board.ts");
      const { applyAction, legalCities, legalRoads, legalSettle } = await import("/src/lib/game/rules.ts");
      let st = createGame({ seed: 20261227, humans: [{ name: "Jarrod" }], bots: 3 });
      st.rollOff = null;
      st.phase = "setupSettle";
      st.setupIndex = 0;
      st.current = st.players[0].id;
      let n = 0;
      while (st.phase === "setupSettle" || st.phase === "setupRoad") {
        const settle = st.phase === "setupSettle";
        const spots = settle ? legalSettle(st, st.current, true).filter((id) => st.vertices.find((x) => x.id === id).hexes.length === 3) : legalRoads(st, st.current, true);
        const pick = spots[settle ? (n++ * 11) % spots.length : 0];
        const next = applyAction(st, st.current, settle ? { type: "setupSettle", vertexId: pick } : { type: "setupRoad", edgeId: pick });
        if (next.error) throw new Error(next.error);
        st = next.state;
      }
      const me = st.players[0];
      st.phase = "main";
      st.dice = [3, 4];
      st.current = me.id;
      st.seq++;
      game.setState({ state: st, localId: me.id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
      window.__settled = structuredClone(st);
      return { paths: legalRoads(st, me.id, false).length, outposts: legalSettle(st, me.id, false).length, strongholds: legalCities(st, me.id).length, deck: st.deckLeft ?? st.deck.length };
    });
    check(`${v.tag}: the table has a free path spot, no free outpost spot, an outpost to upgrade and a deck`, table.paths > 0 && table.outposts === 0 && table.strongholds > 0 && table.deck > 0, table);
    await page.getByTestId("hand-dock").waitFor();

    const list = page.getByTestId("build-list");
    const open = async () => {
      if (await list.count()) return;
      await page.getByTestId("build-open").tap({ force: true });
      await list.waitFor();
    };
    // The settled table with this hand and these supplies. Then it waits until the tray shows that hand: the sheet's rows
    // come from the same store.
    const craft = async ({ hand, left = {} }) => {
      await page.evaluate(({ hand, left }) => {
        const g = window.__emberisle;
        const st = structuredClone(window.__settled);
        const me = st.players.find((p) => p.id === st.current);
        st.seq = g.getState().state.seq;
        me.resources = { ...hand };
        if (left.pathsLeft !== undefined) me.pathsLeft = left.pathsLeft;
        if (left.strongholdsLeft !== undefined) me.strongholdsLeft = left.strongholdsLeft;
        if (left.deckLeft !== undefined) {
          st.deckLeft = left.deckLeft;
          st.deck = st.deck.slice(0, left.deckLeft);
        }
        st.seq += 1;
        g.setState({ state: st, buildMode: "none", error: null });
      }, { hand, left });
      await page.waitForFunction((hand) => Object.entries(hand).every(([r, n]) => document.querySelector(`[data-testid="offer-slot-${r}"] [data-testid="hand-count"]`)?.textContent.trim() === String(n)), hand, { timeout: 10_000 });
    };

    for (const h of HANDS) {
      const at = `${v.tag} · ${h.name}`;
      await craft(h);
      await open();
      // What rules.ts and COST say each row is: blocked first, then short of goods, else ready.
      const want = Object.fromEntries(KINDS.map((k) => [k, h.blocked[k] ? "blocked" : goods(k).every((r) => h.hand[r] >= COST[k][r]) ? "ready" : "short"]));
      await page.waitForFunction((want) => Object.entries(want).every(([k, w]) => document.querySelector(`[data-testid="build-${k}"]`)?.dataset.build === w), want, { timeout: 10_000 }).catch(() => {});
      await page.evaluate(() => document.activeElement?.blur());
      const got = await read(page);
      await page.screenshot({ path: `test-results/build-prices-${v.tag}-${h.name.replace(/[^a-z0-9]+/gi, "-")}.png` });
      const rows = KINDS.map((k) => [k, got.rows[k]]);
      const chips = rows.flatMap(([k, r]) => r.chips.map((c) => ({ ...c, k, at: `${k} ${c.good}` })));
      const hollow = chips.filter((c) => c.have === "false");
      const filled = chips.filter((c) => c.have === "true");

      check(`${at}: each row reads ${KINDS.map((k) => want[k]).join(", ")}`, rows.every(([k, r]) => r.build === want[k] && r.disabled === (want[k] !== "ready")), rows.map(([k, r]) => [k, r.build, r.disabled]));
      // The price: one chip per good of COST, in RESOURCES order, with its count only above one.
      check(
        `${at}: every row shows its whole price as chips`,
        rows.every(([k, r]) => JSON.stringify(r.chips.map((c) => [c.good, c.text])) === JSON.stringify(goods(k).map((g) => [g, COST[k][g] > 1 ? String(COST[k][g]) : ""]))),
        rows.map(([k, r]) => [k, r.chips.map((c) => [c.good, c.text])]),
      );
      check(
        `${at}: a chip is marked held when the hand covers that good, short when it does not`,
        chips.length > 0 && chips.every((c) => c.have === String(h.hand[c.good] >= COST[c.k][c.good])),
        chips.map((c) => [c.at, c.have, h.hand[c.good], COST[c.k][c.good]]),
      );
      // A hollow chip: white inside, the good's colour on a drawn edge and on the icon and count.
      check(`${at}: ${hollow.length} short chips are hollow: a white fill and an edge of 1 px or more`, hollow.every((c) => same(c.fill.slice(0, 3), WHITE) && c.fill[3] === 255 && c.edge && c.edge[3] === 255 && c.edgeWidth >= 1), hollow.map((c) => [c.at, c.fill, c.edge, c.edgeWidth]));
      const thin = hollow.flatMap((c) => [["edge", c.edge], ["icon", c.icon]].flatMap(([part, ink]) => [["the chip", c.fill], ["the sheet", got.sheet]].map(([on, bg]) => [`${c.at} ${part} on ${on}`, ink ? Math.round(ratio(ink, bg) * 100) / 100 : 0])));
      check(`${at}: hollow chip edges and icons are 3:1 or more on the chip and on the sheet${thin.length ? ` (lowest ${Math.min(...thin.map((t) => t[1])).toFixed(2)}:1)` : ""}`, thin.every((t) => t[1] >= 3), thin.filter((t) => t[1] < 3));
      const faint = hollow.filter((c) => c.text).map((c) => [`${c.at} count`, Math.round(ratio(c.ink, c.fill) * 100) / 100]);
      check(`${at}: a hollow chip's count is 4.5:1 or more on the chip${faint.length ? ` (lowest ${Math.min(...faint.map((t) => t[1])).toFixed(2)}:1)` : ""}`, faint.every((t) => t[1] >= 4.5), faint.filter((t) => t[1] < 4.5));
      // A filled chip: the good's own fill, no edge, and it is not the hollow chip's white.
      check(`${at}: ${filled.length} held chips are filled, with no white inside`, filled.every((c) => c.fill[3] === 255 && !same(c.fill.slice(0, 3), WHITE) && !same(c.fill.slice(0, 3), got.sheet.slice(0, 3)) && ratio(c.ink, c.fill) >= 4.5), filled.map((c) => [c.at, c.fill, c.ink]));
      const paint = Object.fromEntries(RESOURCES.map((g) => [g, [...new Set(filled.filter((c) => c.good === g).map((c) => c.fill.join()))]]));
      check(`${at}: a filled chip has one fill per good, and five goods have five fills`, Object.values(paint).every((p) => p.length <= 1) && new Set(Object.values(paint).flat()).size === Object.values(paint).flat().length, paint);
      check(`${at}: every chip's icon is drawn inside its chip`, chips.every((c) => c.iconBox && c.iconBox.width >= 16 && c.iconBox.left >= c.box.left - 0.5 && c.iconBox.right <= c.box.right + 0.5 && c.iconBox.top >= c.box.top - 0.5 && c.iconBox.bottom <= c.box.bottom + 0.5), chips.map((c) => [c.at, c.iconBox, c.box]));
      // A hidden or collapsed chip keeps its colours, so the checks above would read it as drawn.
      check(`${at}: every chip and its icon is on screen: visible, full opacity, not collapsed`, chips.every((c) => c.shown), chips.filter((c) => !c.shown).map((c) => [c.at, c.box]));
      check(`${at}: no text in the sheet is danger red`, got.red.length === 0, got.red);

      for (const [k, r] of rows) {
        const need = goods(k).filter((g) => h.hand[g] < COST[k][g]).map((g) => `${COST[k][g] - h.hand[g]} more ${RESOURCE_LABEL[g].toLowerCase()}`);
        if (want[k] === "ready") {
          check(`${at} · ${k}: a ready row has a pill and no reason`, !!r.pill && !r.why && r.pill.text === (k === "card" ? `Buy · ${table.deck} left` : "Place"), [r.pill?.text, r.why?.text]);
        } else if (want[k] === "blocked") {
          // The reason is on screen: its box holds text, it sits in the row and beside or under the chips, not over them.
          const w = r.why;
          const clear = !!w && r.chips.every((c) => c.box.right <= w.box.left + 0.5 || c.box.bottom <= w.box.top + 0.5);
          check(`${at} · ${k}: says "${h.blocked[k]}" on screen with its price and no pill`, !!w && w.text === h.blocked[k] && w.box.width > 40 && w.box.height >= 12 && w.box.left >= r.box.left - 0.5 && w.box.right <= r.box.right + 0.5 && w.box.top >= r.box.top - 0.5 && w.box.bottom <= r.box.bottom + 0.5 && clear && !r.pill && r.chips.length === goods(k).length, [w, r.box, r.chips.map((c) => c.box)]);
          check(`${at} · ${k}: the reason is the quiet grey, 12 px or more, ${w ? ratio(w.ink, got.sheet).toFixed(2) : "?"}:1 on the sheet`, !!w && same(w.ink.slice(0, 3), got.muted.slice(0, 3)) && w.size >= 12 && ratio(w.ink, got.sheet) >= 4.5, w);
        } else {
          // Short of goods: the hollow chips say it. The sentence is off screen and still read out.
          check(`${at} · ${k}: the "You need" sentence is not drawn, and the row has no pill`, !r.pill && (!r.why || (r.why.box.width <= 1 && r.why.box.height <= 1)), [r.why, r.pill]);
          check(`${at} · ${k}: a screen reader still hears "You need ${need.join(" and ")}"`, r.description === `${NAME[k]} · ${goods(k).map((g) => `${COST[k][g]} ${RESOURCE_LABEL[g].toLowerCase()}`).join(", ")} · You need ${need.join(" and ")}`, r.description);
          check(`${at} · ${k}: a short row shows at least one hollow chip`, r.chips.some((c) => c.have === "false"), r.chips.map((c) => [c.good, c.have]));
        }
        check(`${at} · ${k}: the row is one button, ${Math.round(r.box.height)} px tall, with nothing else to press in it`, r.tag === "BUTTON" && r.alone && r.inside === 0 && r.box.height >= 44 && r.box.width >= 44, [r.tag, r.alone, r.inside, r.box]);
        const out = [...r.chips.map((c) => [c.good, c.box]), ...(r.pill ? [["pill", r.pill.box]] : [])].filter(([, b]) => b.left < r.box.left - 0.5 || b.right > r.box.right + 0.5);
        const over = r.pill ? r.chips.filter((c) => c.box.right > r.pill.box.left + 0.5 && c.box.bottom > r.pill.box.top + 0.5).map((c) => c.good) : [];
        check(`${at} · ${k}: the chips and the pill stay inside the row and apart`, out.length === 0 && over.length === 0, [out, over]);
      }
      const pills = rows.filter(([, r]) => r.pill).map(([k, r]) => [k, r.pill.fill.slice(0, 3), Math.round(ratio(r.pill.ink, r.pill.fill) * 100) / 100]);
      check(`${at}: ${pills.length} of the rows have a pill, each the soft fill and never the primary ink, text 4.5:1 or more`, pills.length === KINDS.filter((k) => want[k] === "ready").length && pills.every(([, fill, contrast]) => same(fill, SOFT) && !same(fill, PRIMARY) && contrast >= 4.5), pills);
      // The soft fill is almost the sheet's own colour, so each pill carries a thin ink edge: without it the one thing in the
      // row you can press reads as switched off (the Fable look check on PR 3305).
      const edges = rows.filter(([, r]) => r.pill).map(([k, r]) => [k, r.pill.edge?.slice(0, 3) ?? null, r.pill.edgeWidth, r.pill.edge ? Math.round(ratio(r.pill.edge, got.sheet) * 100) / 100 : 0]);
      check(`${at}: each pill has an ink edge 1 to 2 px wide, 3:1 or more on the sheet`, edges.every(([, edge, width, contrast]) => same(edge, PRIMARY) && width >= 1 && width <= 2 && contrast >= 3), edges);
      check(`${at}: the list is no wider than the sheet`, got.ul.scrollWidth <= got.ul.clientWidth, got.ul);
      if (v.tag === "844x390") check(`${at}: the four rows fit the sheet with no scroll`, got.ul.scrollHeight <= got.ul.clientHeight, got.ul);

      // The numbered points of the issue, each on the hand it names.
      if (h.name === "no goods") check(`${at}: 1. every chip of every row is hollow`, chips.length === KINDS.reduce((n, k) => n + goods(k).length, 0) && filled.length === 0 && hollow.length === chips.length, chips.map((c) => [c.at, c.have]));
      if (h.name === "a path's goods") {
        check(`${at}: 2. Path's chips are filled and it has the Place pill`, got.rows.path.chips.length === 2 && got.rows.path.chips.every((c) => c.have === "true" && !same(c.fill.slice(0, 3), WHITE)) && got.rows.path.pill?.text === "Place", got.rows.path);
        check(`${at}: 2. Stronghold's chips are hollow`, got.rows.stronghold.chips.length === 2 && got.rows.stronghold.chips.every((c) => c.have === "false" && same(c.fill.slice(0, 3), WHITE)), got.rows.stronghold.chips);
      }
      if (h.name === "one of two") {
        for (const [k, held, short] of [["path", "timber", "clay"], ["stronghold", "grain", "ore"]]) {
          const c = Object.fromEntries(got.rows[k].chips.map((c) => [c.good, c]));
          check(`${at}: 3. ${k} shows ${held} filled and ${short} hollow`, got.rows[k].chips.length === 2 && c[held]?.have === "true" && !same(c[held].fill.slice(0, 3), WHITE) && c[short]?.have === "false" && same(c[short].fill.slice(0, 3), WHITE), got.rows[k].chips.map((c) => [c.good, c.have, c.fill]));
        }
      }
    }

    // What a tap does has not changed: a short row refuses, a ready row arms its build and closes the sheet.
    await craft(HANDS[2]);
    await open();
    await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]')?.dataset.build === "short");
    await page.getByTestId("build-path").tap({ force: true });
    await page.waitForFunction(() => document.querySelector('[data-testid="announce-error"]')?.textContent.trim() === "You need 1 more brick", null, { timeout: 5_000 }).catch(() => {});
    const refused = await page.evaluate(() => ({ mode: window.__emberisle.getState().buildMode, open: !!document.querySelector('[data-testid="build-list"]'), said: document.querySelector('[data-testid="announce-error"]')?.textContent.trim() }));
    check(`${v.tag}: a tap on a short Path arms nothing, leaves the sheet open and says what is missing`, refused.mode === "none" && refused.open && refused.said === "You need 1 more brick", refused);
    await craft(HANDS[1]);
    await open();
    await page.waitForFunction(() => document.querySelector('[data-testid="build-path"]')?.dataset.build === "ready");
    await page.getByTestId("build-path").tap({ force: true });
    await list.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
    const armed = await page.evaluate(() => ({ mode: window.__emberisle.getState().buildMode, open: !!document.querySelector('[data-testid="build-list"]') }));
    check(`${v.tag}: a tap on a ready Path arms it and closes the sheet`, armed.mode === "path" && !armed.open, armed);
    await page.evaluate(() => window.__emberisle.getState().setBuildMode("none"));

    // Large text on the narrowest phone: the pill or the reason drops under the price, and nothing sticks out or overlaps.
    if (v.tag === "320x568") {
      await page.evaluate(() => (document.documentElement.style.fontSize = "200%"));
      for (const h of [HANDS[0], HANDS[4]]) {
        const at = `${v.tag} at 200% text · ${h.name}`;
        await craft(h);
        await open();
        await page.evaluate(() => document.activeElement?.blur());
        const got = await read(page);
        await page.screenshot({ path: `test-results/build-prices-${v.tag}-200-${h.name.replace(/[^a-z0-9]+/gi, "-")}.png` });
        const bad = KINDS.flatMap((k) => {
          const r = got.rows[k];
          const parts = [...r.chips.map((c) => [`${k} ${c.good}`, c.box]), ...(r.pill ? [[`${k} pill`, r.pill.box]] : []), ...(r.why && r.why.box.width > 1 ? [[`${k} reason`, r.why.box]] : [])];
          const out = parts.filter(([, b]) => b.left < r.box.left - 0.5 || b.right > r.box.right + 0.5 || b.top < r.box.top - 0.5 || b.bottom > r.box.bottom + 0.5).map(([name]) => `${name} out of its row`);
          const over = parts.flatMap(([a, x], i) => parts.slice(i + 1).filter(([, y]) => x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5).map(([b]) => `${a} over ${b}`));
          return [...out, ...over, ...(r.chips.length === goods(k).length ? [] : [`${k} has ${r.chips.length} chips`]), ...(r.box.height >= 44 ? [] : [`${k} is ${r.box.height} px tall`])];
        });
        check(`${at}: every chip, pill and reason is inside its row and none overlap`, bad.length === 0, bad);
        check(`${at}: the list is no wider than the sheet`, got.ul.scrollWidth <= got.ul.clientWidth && got.list.left >= 0 && got.list.right <= v.width + 0.5, [got.ul, got.list]);
      }
      await page.evaluate(() => (document.documentElement.style.fontSize = ""));
    }
    await ctx.close();
  }
  check("no console errors", errors.length === 0, errors);
} catch (e) {
  console.log(`FAIL ${e.stack ?? e}`);
  fails.push(String(e));
} finally {
  await browser.close();
  await vite.close();
}

console.log(fails.length ? `build-prices-prove: FAIL, ${fails.length} of ${oks + fails.length} checks failed` : `build-prices-prove: PASS, ${oks} checks`);
process.exit(fails.length ? 1 : 0);
