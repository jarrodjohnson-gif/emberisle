// #2035 (owner answer on #1512, q1512-shortfall): while Path, Outpost or Upgrade is armed, the hand row shows what the
// build takes as a red "−N" on each good, in the trade preview's look (data-offer="give" + the offer-delta label). In a
// hotseat game on `main`, at 430x932, 390x844, 844x390 and 1280x720, plus the Duo (890x626, 626x890, 678x466, 466x678), iPhone SE (667x375, 568x320, 320x568) sizes with their safe-area insets, with a hand of 5 of each good:
// - Path shows −1 on Wood and Brick and nothing else; Outpost −1 on Wood, Brick, Sheep and Wheat; Upgrade −3 Wheat, −2 Stone;
//   each label is the trade preview's red (--loss) and each good it takes wears data-offer="give";
// - Cancel, Escape and a turn change clear it and the counts do not move;
// - placing a Path and an Upgrade clears it and the counts fall by exactly the cost;
// - a free path (Path fortune, buildMode roadCard), the knight and the one-tap Fortune buy show no preview;
// - an open trade offer keeps its own preview over an armed build.
// SHOTS=<dir> also saves the hand row, armed and not, at 390x844 and 844x390 (deviceScaleFactor 2).
// Run: npm run build-cost-preview-prove (VITE_PORT, default 8835).
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import * as types from "../src/lib/game/types.ts";
import { legalRoads, legalCities } from "../src/lib/game/rules.ts";

const { COST, RESOURCES } = types;
const PORT = Number(process.env.VITE_PORT) || 8835;
const STEP_MS = 30_000;
const SHOTS = process.env.SHOTS;
const LOSS = "rgb(179, 38, 30)"; // --give #b3261e: the red the tray gives the trade preview (hand-offer-prove GIVE)
const VIEWS = [
  { tag: "430x932", width: 430, height: 932, touch: true },
  { tag: "390x844", width: 390, height: 844, touch: true, shots: true },
  { tag: "844x390", width: 844, height: 390, touch: true, shots: true },
  { tag: "1280x720", width: 1280, height: 720 },
  // Duo, SE and small phones, with the safe-area insets of scripts/hud-safe-area-prove.mjs.
  { tag: "890x626", width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "626x890", width: 626, height: 890, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "678x466", width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { tag: "466x678", width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { tag: "667x375", width: 667, height: 375, touch: true, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  { tag: "568x320", width: 568, height: 320, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { tag: "320x568", width: 320, height: 568, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];
const HAND = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
const KINDS = ["path", "outpost", "stronghold"];
const WANT = (kind) => Object.fromEntries(RESOURCES.map((r) => [r, COST[kind][r] ? `−${COST[kind][r]}` : null]));
const NOTHING = Object.fromEntries(RESOURCES.map((r) => [r, null]));
// The costs the issue names, so a change to COST fails here and not silently.
assert.deepEqual(WANT("path"), { ...NOTHING, timber: "−1", clay: "−1" });
assert.deepEqual(WANT("outpost"), { ...NOTHING, timber: "−1", clay: "−1", wool: "−1", grain: "−1" });
assert.deepEqual(WANT("stronghold"), { ...NOTHING, grain: "−3", ore: "−2" });

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: !!process.env.SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
let code = 0;
try {
  for (const v of VIEWS) {
    const tag = v.tag;
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch, deviceScaleFactor: v.shots ? 2 : 1, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
    page.setDefaultTimeout(STEP_MS);
    page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle);
    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle.getState().state);
    await page.mouse.move(0, 0);

    // The seat on turn in `main`, an outpost of its own on a three-hex corner, the full hand; returns the state.
    const craft = (hand = HAND) =>
      page.evaluate((hand) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const me = st.players.find((p) => p.id === st.current);
        st.phase = "main";
        st.dice = [3, 4];
        me.resources = { ...hand };
        if (!st.vertices.some((x) => x.building?.playerId === me.id)) st.vertices.find((x) => x.hexes.length === 3).building = { playerId: me.id, kind: "outpost" };
        st.seq += 1;
        g.setState({ state: st, buildMode: "none", error: null, offer: null, declined: [] });
        return st;
      }, hand);
    const read = () =>
      page.evaluate(() => {
        const out = { labels: {}, edges: {}, colours: {}, counts: {} };
        for (const r of ["timber", "clay", "wool", "grain", "ore"]) {
          const slot = document.querySelector(`[data-testid="offer-slot-${r}"]`);
          const label = slot.querySelector('[data-testid="offer-delta"]');
          out.labels[r] = label?.textContent ?? null;
          out.edges[r] = slot.dataset.offer ?? null;
          out.colours[r] = label ? getComputedStyle(label).color : null;
          out.counts[r] = Number(slot.querySelector('[data-testid="hand-count"]').textContent);
        }
        return out;
      });
    const tap = (loc) => (v.touch ? loc.tap({ force: true }) : loc.click({ force: true }));
    const mode = () => page.evaluate(() => window.__emberisle.getState().buildMode);
    // Arms through the real Build list, as a player does.
    // (Outpost has no legal spot on this board, so its row refuses a tap; it is armed on the store, as a spot would.)
    const arm = async (kind) => {
      if (kind === "outpost") {
        await page.evaluate(() => window.__emberisle.getState().setBuildMode("outpost"));
        return;
      }
      await tap(page.getByTestId("build-open"));
      await page.getByTestId("build-list").waitFor();
      await tap(page.getByTestId(`build-${kind}`));
      await page.waitForFunction((k) => window.__emberisle.getState().buildMode === k, kind);
    };
    const expectPreview = async (kind, why) => {
      await page.waitForFunction((n) => document.querySelectorAll('[data-testid="offer-delta"]').length === n, Object.keys(COST[kind]).length);
      const got = await read();
      assert.deepEqual(got.labels, WANT(kind), `${tag}: ${why}: labels`);
      for (const r of RESOURCES) {
        assert.equal(got.edges[r], COST[kind][r] ? "give" : null, `${tag}: ${why}: ${r} edge`);
        if (COST[kind][r]) assert.equal(got.colours[r], LOSS, `${tag}: ${why}: ${r} label colour`);
      }
      return got;
    };
    const expectClear = async (why) => {
      await page.waitForFunction(() => !document.querySelector('[data-testid="offer-delta"]') && !document.querySelector("[data-offer]"));
      assert.deepEqual((await read()).labels, NOTHING, `${tag}: ${why}`);
    };
    // The hand the craft gave raises a +N flash; the picture waits for it to end (on the compact hand it hides the label).
    const shot = async (name) => {
      if (!SHOTS || !v.shots) return;
      await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'));
      await page.getByTestId("hand-dock").screenshot({ path: `${SHOTS}/${name}-${tag}.png` });
    };
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });

    const st0 = await craft();
    await expectClear("unarmed: no preview");
    await shot("not-armed");

    for (const kind of KINDS) {
      await craft();
      await arm(kind);
      const armed = await expectPreview(kind, "armed");
      await shot(`armed-${kind}`);
      // Cancel clears it, the counts do not move.
      await tap(page.getByTestId("build-cancel"));
      await expectClear(`${kind}: Cancel clears`);
      assert.deepEqual((await read()).counts, armed.counts, `${tag}: ${kind}: Cancel leaves the counts`);
      // Escape does too.
      await arm(kind);
      await expectPreview(kind, "re-armed");
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => window.__emberisle.getState().buildMode === "none");
      await expectClear(`${kind}: Escape clears`);
      assert.deepEqual((await read()).counts, armed.counts, `${tag}: ${kind}: Escape leaves the counts`);
      // A change of turn clears it with no flash.
      await arm(kind);
      await expectPreview(kind, "armed before the turn ends");
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.current = st.players.find((p) => p.id !== st.current).id;
        st.seq += 1;
        g.setState({ state: st });
      });
      await expectClear(`${kind}: a turn change clears`);
      assert.equal(await page.locator('[data-testid="resource-flash"]').count(), 0, `${tag}: ${kind}: no flash on a turn change`);
    }

    // Placing: the preview clears and the counts fall by exactly the cost.
    for (const kind of ["path", "stronghold"]) {
      const st = await craft();
      await arm(kind);
      const armed = await expectPreview(kind, `armed before placing ${kind}`);
      const me = st.players.find((p) => p.id === st.current);
      const action =
        kind === "path" ? { type: "buildPath", edgeId: legalRoads(st, me.id, false)[0] } : { type: "buildStronghold", vertexId: legalCities(st, me.id)[0] };
      assert.ok(Object.values(action)[1] !== undefined, `${tag}: a legal spot for ${kind}`);
      await page.evaluate((a) => window.__emberisle.getState().dispatch(a), action);
      await page.waitForFunction((k) => window.__emberisle.getState().buildMode === "none", kind);
      await expectClear(`${kind}: placing clears`);
      const after = (await read()).counts;
      for (const r of RESOURCES) assert.equal(after[r], armed.counts[r] - (COST[kind][r] ?? 0), `${tag}: ${kind}: ${r} falls by exactly the cost`);
    }

    // No preview for a free path, the knight or the one-tap Fortune buy.
    for (const m of ["roadCard", "knight"]) {
      await craft();
      await page.evaluate((m) => window.__emberisle.getState().setBuildMode(m), m);
      await page.waitForTimeout(150);
      await expectClear(`${m} shows no preview`);
    }
    await craft();
    await tap(page.getByTestId("build-open"));
    await page.getByTestId("build-list").waitFor();
    await tap(page.getByTestId("build-card"));
    await page.waitForFunction(() => window.__emberisle.getState().state.players.find((p) => p.id === window.__emberisle.getState().state.current).resources.ore === 4);
    await page.waitForTimeout(150);
    await expectClear("a Fortune buy is one tap and shows no preview");
    assert.equal(await mode(), "none", `${tag}: Fortune arms nothing`);

    // An open trade offer keeps its own preview over an armed build.
    await craft();
    await arm("path");
    await page.evaluate(() => {
      const s = window.__emberisle.getState();
      const from = s.state.players.find((p) => p.id !== s.state.current).id;
      window.__emberisle.setState({ offer: { tradeId: "t2035", from, fromName: "Bot", give: { ore: 1 }, want: { wool: 1 }, until: Date.now() + 60000 }, declined: [] });
    });
    await page.waitForFunction(() => document.querySelector('[data-testid="offer-slot-ore"] [data-testid="offer-delta"]'));
    assert.deepEqual((await read()).labels, { ...NOTHING, wool: "−1", ore: "+1" }, `${tag}: the open offer wins over the armed build`);
    console.log(`${tag}: Path, Outpost and Upgrade show their cost as a red −N; cancel, Escape, turn change and placing clear it; free path, knight and Fortune show none; an offer wins`);
    await ctx.close();
  }
  if (errors.length) throw new Error(`console errors: ${errors.join(" | ")}`);
  console.log("build cost preview prove ok");
} catch (e) {
  console.log("FAIL", e.stack ?? e.message);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  process.exit(code);
}
