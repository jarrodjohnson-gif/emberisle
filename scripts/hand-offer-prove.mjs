// #820: an open trade offer raises the hand cards it changes. What this seat gives rises with a red "−N" tag; what it gets
// rises with a green "+N" tag (#1595: the tag carries the colour, the column itself has no edge, since a box marks only what
// you can press). Both clear when the offer closes or this seat answers it. Under reduced motion the tag stays and nothing lifts.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8820;
const STEP_MS = 15_000;
const RESOURCES = ["timber", "clay", "wool", "grain", "ore"];
const RED = "rgb(138, 34, 25)"; // --loss #8a2219
const GREEN = "rgb(16, 86, 42)"; // --gain #10562a
// #1595: in the tray the tag is in the Give and Get colours (styles.css, .hud-tray --give and --get).
const GIVE = "rgb(179, 38, 30)"; // --give #b3261e
const GET = "rgb(30, 122, 70)"; // --get #1e7a46

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
let code = 0;
// #2450: the Duo, SE and small-phone sizes, each touch, with the safe-area insets from hud-safe-area-prove.mjs.
const VIEWS = [
  { size: "1280x720", width: 1280, height: 720 },
  { size: "890x626", width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { size: "626x890", width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { size: "678x466", width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { size: "466x678", width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { size: "320x568", width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { size: "568x320", width: 568, height: 320, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
];
try {
  for (const v of VIEWS) for (const reduced of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, reducedMotion: reduced ? "reduce" : "no-preference", ...(v.insets ? { hasTouch: true, isMobile: true } : {}) });
    const page = await ctx.newPage();
    if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.getByRole("button", { name: "Play with bots", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle?.getState().state, null, { timeout: STEP_MS });
    // Hold a good of each kind so the hand is on the table, then open and close offers straight on the store.
    await page.evaluate(() => {
      const s = window.__emberisle.getState();
      window.__emberisle.setState({
        state: { ...s.state, players: s.state.players.map((p) => (p.id === s.localId ? { ...p, resources: { timber: 1, clay: 1, wool: 1, grain: 2, ore: 1 } } : p)) },
      });
    });
    const setOffer = (o, answered = false) =>
      page.evaluate(([o, answered]) => {
        const s = window.__emberisle.getState();
        const from = o?.mine ? s.localId : s.state.players.find((p) => p.id !== s.localId).id;
        window.__emberisle.setState({
          offer: o && { tradeId: "t820", from, fromName: "Bot", give: o.give, want: o.want, until: Date.now() + 20000 },
          declined: answered ? [s.localId] : [],
        });
      }, [o, answered]);
    const read = () =>
      page.evaluate(() =>
        Object.fromEntries(["timber", "clay", "wool", "grain", "ore"].map((r) => {
          const slot = document.querySelector(`[data-testid="offer-slot-${r}"]`);
          const label = slot.querySelector('[data-testid="offer-delta"]');
          const card = slot.querySelector(`[data-testid="resource-${r}"]`);
          const t = getComputedStyle(slot).transform;
          return [r, { offer: slot.dataset.offer ?? null, label: label?.textContent ?? null, color: label && getComputedStyle(label).color,
            edge: getComputedStyle(card).boxShadow, lift: t === "none" ? 0 : new DOMMatrixReadOnly(t).m42 }];
        })),
      );
    const lifted = reduced ? 0 : -3;
    // The lift is a transition, so poll until every slot has settled where it should be.
    const settled = async (want) => {
      const lifts = RESOURCES.map((r) => (want[r] ? lifted : 0));
      await page.waitForFunction(
        (lifts) => ["timber", "clay", "wool", "grain", "ore"].every((r, i) => {
          const t = getComputedStyle(document.querySelector(`[data-testid="offer-slot-${r}"]`)).transform;
          return (t === "none" ? 0 : new DOMMatrixReadOnly(t).m42) === lifts[i];
        }),
        lifts, { timeout: STEP_MS },
      );
      return read();
    };
    const check = (got, want, tag) => {
      for (const r of RESOURCES) {
        const w = want[r];
        const g = got[r];
        assert.equal(g.offer, w?.[0] ?? null, `${tag}: ${r} offer`);
        assert.equal(g.label, w?.[1] ?? null, `${tag}: ${r} label`);
        assert.equal(g.lift, w ? lifted : 0, `${tag}: ${r} lift`);
        if (w) {
          assert.equal(g.color, w[0] === "give" ? GIVE : GET, `${tag}: ${r} label colour`);
          assert.ok(![RED, GREEN, GIVE, GET].some((c) => g.edge.includes(c)), `${tag}: ${r} column has no edge (the tag carries the colour) ${g.edge}`);
        } else assert.ok(!g.edge.includes(RED) && !g.edge.includes(GREEN), `${tag}: ${r} has no edge`);
      }
    };
    const tag = `${v.size} ${reduced ? "reduced" : "motion"}`;

    // Another seat offers 1 clay for 1 timber: this seat gives timber and gets clay.
    await setOffer({ give: { clay: 1 }, want: { timber: 1 } });
    check(await settled({ timber: 1, clay: 1 }), { timber: ["give", "−1"], clay: ["get", "+1"] }, `${tag} received`);
    // This seat answers: it clears at once.
    await setOffer({ give: { clay: 1 }, want: { timber: 1 } }, true);
    check(await settled({}), {}, `${tag} answered`);
    // This seat's own offer reads from its own side: it gives `give` and gets `want`.
    await setOffer({ mine: true, give: { grain: 2 }, want: { ore: 1 } });
    check(await settled({ grain: 1, ore: 1 }), { grain: ["give", "−2"], ore: ["get", "+1"] }, `${tag} own`);
    // The offer ends.
    await setOffer(null);
    check(await settled({}), {}, `${tag} closed`);
    console.log(`${tag}: received, answered, own and closed offers raise and clear the right cards`);
    await ctx.close();
  }
  // The compact hand (844x390) has one label slot per card: while a gain/loss flash holds a card, its offer label
  // steps aside so the two never print over each other. The edge stays, and the label returns when the flash ends.
  {
    const ctx = await browser.newContext({ viewport: { width: 844, height: 390 } });
    const page = await ctx.newPage();
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.getByRole("button", { name: "Play with bots", exact: true }).click();
    await page.waitForFunction(() => window.__emberisle?.getState().state, null, { timeout: STEP_MS });
    const setHand = (resources) =>
      page.evaluate((resources) => {
        const s = window.__emberisle.getState();
        window.__emberisle.setState({ state: { ...s.state, players: s.state.players.map((p) => (p.id === s.localId ? { ...p, resources } : p)) } });
      }, resources);
    await setHand({ timber: 1, clay: 1, wool: 1, grain: 2, ore: 1 });
    await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'), null, { timeout: STEP_MS });
    await page.evaluate(() => {
      const s = window.__emberisle.getState();
      const from = s.state.players.find((p) => p.id !== s.localId).id;
      window.__emberisle.setState({ offer: { tradeId: "t820", from, fromName: "Bot", give: { clay: 1 }, want: { timber: 1 }, until: Date.now() + 60000 }, declined: [] });
    });
    // Timber gives a good away: a -1 flash lands on the card that already shows the offer's -1.
    await setHand({ timber: 0, clay: 1, wool: 1, grain: 2, ore: 1 });
    await page.getByTestId("resource-flash").waitFor({ timeout: STEP_MS });
    const boxes = await page.evaluate(() => {
      const visible = (el) => (el && el.getClientRects().length ? el.getBoundingClientRect() : null);
      const pick = (r) => {
        const slot = document.querySelector(`[data-testid="offer-slot-${r}"]`);
        const rect = (el) => { const b = visible(el); return b && [b.left, b.top, b.right, b.bottom]; };
        return { offer: rect(slot.querySelector('[data-testid="offer-delta"]')), flash: rect(slot.querySelector('[data-testid="resource-flash"]')), edge: slot.dataset.offer };
      };
      return { timber: pick("timber"), clay: pick("clay") };
    });
    assert.ok(boxes.timber.flash, "short: the flash shows on timber");
    assert.equal(boxes.timber.offer, null, "short: the offer label steps aside for the flash");
    assert.equal(boxes.timber.edge, "give", "short: timber keeps its offer edge");
    assert.ok(boxes.clay.offer && !boxes.clay.flash, "short: clay, with no flash, keeps its offer label");
    await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'), null, { timeout: STEP_MS });
    const back = await page.evaluate(() => document.querySelector('[data-testid="offer-slot-timber"] [data-testid="offer-delta"]')?.getClientRects().length);
    assert.ok(back, "short: the offer label returns once the flash ends");
    console.log("short 844x390: a flash and an offer on one card never overlap, and the offer label returns");
    await ctx.close();
  }
  if (errors.length) throw new Error(`console errors: ${errors.join(" | ")}`);
  console.log("hand offer prove ok");
} catch (e) {
  console.log("FAIL", e.stack ?? e.message);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  process.exit(code);
}
