// One tray, slice C (docs/design/one-tray): offers, discards and take-from live in the tray. In a practice game past setup,
// at 390x844 and 844x390 (touch) and 1280x720, and in a three-seat hotseat game at 390x844:
// - an offer I can answer: the top line is one sentence, "Tide (bot): give 1 wood, get 1 brick", give in red (#b3261e) and
//   get in green (#1e7a46); the action row is No and Yes, Yes primary (#1f3d3b). Yes moves the goods; No closes my offer;
// - an offer I cannot pay: "Tide (bot) is looking for 2 stone" and Dismiss alone, described by the hidden reason;
// - my own offer: "You offer 1 wood for 1 stone", who has said no, and Cancel alone; Cancel closes it. The outcome line
//   then sits where the newest event does, in the top line;
// - a discard: the top line says how many, the hand becomes five tokens, a tap adds one, the minus takes one back, the
//   count never passes what is owed, and "Discard N" is off until the count is right, then discards exactly those goods;
//   each token's symbol has the hand's colour for that good (#1595);
// - take-from: the top line asks "Take from whom?" and the action row is one button per seat with its colour dot; a
//   press moves the wayfarer and takes one good from that seat;
// - hotseat: a seat that owes a discard on another seat's turn is named in the top line and picks from its own goods;
//   take-from asks the seat on turn;
// - in every state: one tray surface (nothing in the stack but a button, a token, the dice or a mark has a fill, a box or a
//   shadow, and no offer or prompt floats outside the stack), every button and token at least 44 px in both directions, no
//   visible text under 12 px, the stack inside the viewport, and the measured bottom inset (`__isle.liveInsets()`) within
//   4 px of the declared one (`__isle.insets()`) at 390x844, 430x932, 1280x720, 890x626, 626x890, 678x466, 466x678, 568x320
//   and 320x568;
// - zero page errors.
// Every failure is listed before the run fails. SHOTS=1 also writes real-game PNGs at device scale 2 into
// docs/proofs/1546/ for 430x932, 390x844, 844x390 and 1280x720. Run: npm run tray-offers-prove
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { sheetAtRest } from "./sheet-at-rest.mjs";
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction, stealTargets } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";

const STEP_MS = 30_000;
const SHOTS = process.env.SHOTS === "1";
const SHOT_DIR = process.env.SHOT_DIR || "docs/proofs/1546";
const VIEWS = [
  { tag: "390x844", width: 390, height: 844, touch: true, full: true, inset: true },
  { tag: "844x390", width: 844, height: 390, touch: true, full: true },
  { tag: "1280x720", width: 1280, height: 720, full: true, inset: true },
  { tag: "430x932", width: 430, height: 932, touch: true, inset: true },
  { tag: "667x375", width: 667, height: 375, touch: true, full: true, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  // The Duo inner and outer screens and the SE-class sideways phone, with their safe areas (#2571). 320x568 is the last row (#2717).
  { tag: "890x626", width: 890, height: 626, touch: true, full: true, inset: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "626x890", width: 626, height: 890, touch: true, full: true, inset: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { tag: "678x466", width: 678, height: 466, touch: true, full: true, inset: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { tag: "466x678", width: 466, height: 678, touch: true, full: true, inset: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { tag: "568x320", width: 568, height: 320, touch: true, full: true, inset: true, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
  { tag: "320x568", width: 320, height: 568, touch: true, full: true, inset: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];
const INK = "rgb(31, 61, 59)";
const GIVE = "rgb(179, 38, 30)";
const GET = "rgb(30, 122, 70)";
const HAND = { timber: 2, clay: 1, wool: 0, grain: 2, ore: 0 };
const EIGHT = { timber: 3, clay: 2, wool: 0, grain: 2, ore: 1 };
const sum = (bag) => RESOURCES.reduce((n, r) => n + (bag[r] ?? 0), 0);

// A game past setup. Practice: Ember (p0) and three bots. Hotseat: three people. `patch` crafts the state under test.
function game({ hotseat = false, hand = HAND, phase = "main", current = "p0", patch } = {}) {
  let g = createGame(hotseat ? { humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0, seed: 11 } : { humans: [{ name: "Ember" }], bots: 3, seed: 11 });
  while (g.phase !== "roll") g = applyAction(g, g.current, chooseBotAction(g, g.current)).state;
  g.phase = phase;
  g.current = current;
  g.dice = [3, 4];
  for (const p of g.players) p.resources = p.id === "p0" ? { ...hand } : { timber: 2, clay: 2, wool: 2, grain: 2, ore: 2 };
  patch?.(g);
  return g;
}

// The wayfarer's turn for p0, with a hex that two other seats sit on, so the pick asks "Take from whom?".
function robberGame(opts) {
  let hexId = null;
  const g = game({
    ...opts,
    phase: "robber",
    patch: (g) => {
      const others = g.players.filter((p) => p.id !== "p0").slice(0, 2);
      const hex = g.hexes.find((h) => h.id !== g.robberHex);
      const corners = g.vertices.filter((v) => v.hexes.includes(hex.id));
      for (const v of corners) v.building = undefined;
      corners[0].building = { playerId: others[0].id, kind: "outpost" };
      corners[3].building = { playerId: others[1].id, kind: "outpost" };
      hexId = hex.id;
    },
  });
  const targets = stealTargets(g, hexId, "p0");
  if (targets.length !== 2) throw new Error(`the crafted hex has ${targets.length} seats to take from, want 2`);
  return { g, hexId, targets };
}

if (SHOTS) mkdirSync(SHOT_DIR, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const PORT = vite.httpServer.address().port;
const browser = await chromium.launch({ paintBoard: SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const failures = [];
const check = (ok, msg) => {
  if (!ok) {
    failures.push(msg);
    console.log(`FAIL ${msg}`);
  }
  return ok;
};
let code = 0;

// Everything the rules read off the bottom stack.
// #1595: an offered hand column has no border (no inset ring), and its "−N" or "+N" tag sits above the column, clear of the
// column's symbol and number.
const handMarks = async (page) => {
  // Measured at rest: a hand column's gain or loss motion moves its symbol while it runs.
  await page.waitForFunction(() => (document.querySelector('[data-testid="hand-dock"]')?.getAnimations({ subtree: true }).length ?? 0) === 0, null, { timeout: 10_000 });
  return page.evaluate(() => [...document.querySelectorAll("[data-hud-stack] [data-offer]")].map((slot) => {
    const card = slot.querySelector(".goods-card");
    const tag = slot.querySelector('[data-testid="offer-delta"]').getBoundingClientRect();
    const parts = [...card.querySelectorAll(":scope > .goods-icon, :scope > .goods-count, :scope > .goods-label")].filter((el) => el.getBoundingClientRect().height > 1);
    const over = parts.filter((el) => { const r = el.getBoundingClientRect(); return r.left < tag.right && tag.left < r.right && r.top < tag.bottom && tag.top < r.bottom; });
    const top = (r) => Math.round(r.top), bot = (r) => Math.round(r.bottom);
    return { kind: slot.dataset.offer, ring: /inset/.test(getComputedStyle(card).boxShadow), above: tag.top < card.getBoundingClientRect().top, hit: over.length > 0, tag: [top(tag), bot(tag)], over: over.map((el) => `${el.getAttribute("class")} ${top(el.getBoundingClientRect())}-${bot(el.getBoundingClientRect())}`) };
  }));
};
// #1595: the top line's dot, if any, is a seat's colour: in a discard and in "take from whom" there is none, or the seat's own.
const lineDot = (page) =>
  page.evaluate(() => {
    const b = document.querySelector('[data-hud-stack] [data-testid="turn-banner"]');
    const cs = getComputedStyle(b, "::before");
    const seats = window.__emberisle.getState().state.players.map((p) => p.color);
    const probe = document.createElement("i");
    document.body.append(probe);
    const rgb = seats.map((c) => { probe.style.color = c; return getComputedStyle(probe).color; });
    probe.remove();
    return { shown: cs.content !== "none" && cs.display !== "none", color: cs.backgroundColor, seat: rgb.includes(cs.backgroundColor) };
  });

const readStack = (page) =>
  page.evaluate(() => {
    const s = document.querySelector("[data-hud-stack]");
    const sr = s.getBoundingClientRect();
    const seen = (el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 1 && r.height > 1 && cs.visibility !== "hidden" && cs.display !== "none" && !el.closest(".sr-only,[hidden]");
    };
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10, top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    const name = (el) => el.dataset.testid ?? el.getAttribute("aria-label") ?? el.textContent.trim().slice(0, 24);
    const small = [];
    for (const el of s.querySelectorAll("*")) {
      const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join("");
      if (!text || !seen(el)) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 12) small.push(`${text.slice(0, 24)} ${size}px`);
    }
    // A second surface: anything in the stack with a fill, a border or a shadow that is not a thing to press (a button, a
    // token, a hand column) or a small mark on one (a dot, a badge).
    const clear = (c) => !c || c === "transparent" || /rgba\(.*, 0\)$/.test(c);
    const boxes = [];
    for (const el of s.querySelectorAll("*")) {
      if (!seen(el) || el.closest("button, [role='button'], .trade-resource, svg, [data-testid='dice-row']")) continue;
      const r = el.getBoundingClientRect();
      // A mark (a dot, a badge, one of my numbers' 20 px chips) is not a surface.
      if (r.height <= 24.5) continue;
      const cs = getComputedStyle(el);
      // A line on one side (the divider between hand columns, another seat's colour beside the status) is not a box.
      const border = ["Top", "Right", "Bottom", "Left"].filter((k) => parseFloat(cs[`border${k}Width`]) > 0 && !clear(cs[`border${k}Color`])).length > 1;
      if (!clear(cs.backgroundColor) || border || cs.boxShadow !== "none") boxes.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 2).join(".")} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    const floats = [...document.querySelectorAll('[data-testid="trade-toast"], [aria-label="The wayfarer takes a card"], [data-testid="discard-pick"]')].filter((el) => !s.contains(el)).length;
    const line = s.querySelector(".trade-line");
    const tone = (sel) => { const el = s.querySelector(sel); return el ? { text: el.textContent.trim(), color: getComputedStyle(el).color } : null; };
    const actionRow = (root) => [...(root?.querySelectorAll("button") ?? [])].filter(seen).map((b) => ({ name: name(b), text: b.textContent.trim(), ...box(b), primary: getComputedStyle(b).backgroundColor === "rgb(31, 61, 59)", disabled: b.disabled, dot: !!b.querySelector("span[aria-hidden='true']") }));
    return {
      rect: { left: sr.left, top: sr.top, right: sr.right, bottom: sr.bottom },
      surface: getComputedStyle(s).backgroundColor,
      banner: (() => { const b = s.querySelector('[data-testid="turn-banner"]'); return b && seen(b) ? b.textContent.trim() : null; })(),
      event: (() => { const b = s.querySelector('[data-testid="log-line"]'); return b && seen(b) ? b.textContent.trim() : null; })(),
      line: line && seen(line) ? { text: line.textContent.trim(), ...box(line), size: parseFloat(getComputedStyle(line).fontSize) } : null,
      give: tone(".trade-line .trade-give-text"),
      get: tone(".trade-line .trade-get-text"),
      wait: (() => { const w = s.querySelector(".trade-wait"); return w && seen(w) ? w.textContent.trim() : null; })(),
      outcome: (() => { const o = s.querySelector('[data-testid="trade-outcome"]'); return o && seen(o) ? { text: o.textContent.trim(), ...box(o) } : null; })(),
      buttons: [...s.querySelectorAll("button, [role='button']")].filter(seen).map((b) => ({ name: name(b), ...box(b) })),
      answers: actionRow(s.querySelector(".trade-answers")),
      takes: actionRow(s.querySelector(".take-row")),
      discard: actionRow(s.querySelector(".discard-pick"))?.filter((b) => /^Discard/.test(b.text)),
      tokens: [...s.querySelectorAll(".discard-pick .discard-good")].map((t) => { const kind = t.dataset.testid.replace("discard-", ""); const back = s.querySelector(`[data-testid="discard-back-${kind}"]`); return { kind, owned: t.querySelector(".discard-keep")?.textContent, badge: back && !back.hasAttribute("aria-disabled") ? back.textContent.trim() : null, icon: getComputedStyle(t.querySelector("svg")).color, handIcon: (() => { const h = s.querySelector(`[data-testid="resource-${kind}"] > .goods-icon`); return h ? getComputedStyle(h).color : null; })(), ink: getComputedStyle(t).color, ...box(t) }; }),
      hand: [...s.querySelectorAll('[data-testid^="resource-"]')].filter((c) => /^resource-(timber|clay|wool|grain|ore)$/.test(c.dataset.testid) && seen(c)).length,
      handBox: (() => { const h = s.querySelector('[data-testid="hand-dock"]'); return h && seen(h) ? box(h) : null; })(),
      count: s.querySelector('[data-testid="discard-count"]')?.textContent ?? null,
      small,
      boxes,
      floats,
    };
  });

try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch, deviceScaleFactor: SHOTS ? 2 : 1 });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    const page = await ctx.newPage();
    page.setDefaultTimeout(STEP_MS);
    if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
    page.on("pageerror", (e) => errors.push(`${v.tag}: ${e}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`${v.tag}: ${m.text()}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
    const tag = v.tag;
    let hotseat = false;
    const load = async (g, extra = {}) => {
      await page.evaluate(([g, extra, hotseat]) => {
        const e = window.__emberisle;
        const s = e.getState();
        if (s.screen !== "play" || (s.mode === "hotseat") !== hotseat) hotseat ? s.startHotseat(3) : s.startAi();
        // The other seats stay still, so each state holds while it is read.
        e.setState({ runBots: () => {}, state: g, buildMode: "none", pendingPlace: null, pendingSteal: null, error: null, banner: null, toast: null, offer: null, declined: [], tradeOutcome: null, tradeTaker: null, ...extra });
      }, [g, extra, hotseat]);
      return g;
    };
    const offer = (from, give, want, g) => ({ tradeId: `proof-${from}`, from, fromName: g.players.find((p) => p.id === from).name, give, want, until: null });
    const store = (fn) => page.evaluate(fn);
    const activeName = () => page.evaluate(() => { const a = document.activeElement; return a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); });
    const activeId = () => page.evaluate(() => document.activeElement?.id);
    const press = async (loc) => {
      if (v.touch) await loc.tap({ force: true });
      else await loc.click({ force: true });
    };
    const settle = () => page.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r)); });
    const shot = async (name) => {
      // A crafted hand flashes +N and -N as it loads; the pictures wait for that to clear.
      if (SHOTS) await page.waitForFunction(() => !document.querySelector('[data-testid="resource-flash"]'));
      if (SHOTS) await page.screenshot({ path: `${SHOT_DIR}/${name}-${tag}.png` });
    };
    // The rules every state keeps.
    const rules = async (s, at, inset = v.inset) => {
      for (const b of s.buttons) check(b.w >= 44 && b.h >= 44, `${at}: ${b.name} is ${b.w}x${b.h}, under 44 px`);
      check(s.small.length === 0, `${at}: text under 12 px in the stack: ${s.small.join("; ")}`);
      const r = s.rect;
      check(r.left >= 0 && r.top >= 0 && r.right <= v.width && r.bottom <= v.height, `${at}: the stack ${JSON.stringify(r)} leaves the ${tag} viewport`);
      for (const b of s.buttons) check(b.left >= r.left - 0.5 && b.right <= r.right + 0.5 && b.top >= r.top - 0.5 && b.bottom <= r.bottom + 0.5, `${at}: ${b.name} ${JSON.stringify(b)} leaves the tray ${JSON.stringify(r)}`);
      check(s.surface === "rgb(251, 253, 252)", `${at}: the tray is ${s.surface}, want #fbfdfc`);
      check(s.boxes.length === 0, `${at}: a second surface in the tray: ${s.boxes.join("; ")}`);
      check(s.floats === 0, `${at}: ${s.floats} offer, discard or take-from box(es) outside the tray`);
      if (inset) {
        const m = await page.evaluate(() => ({ live: window.__isle.liveInsets(), hole: window.__isle.insets() }));
        check(Math.abs(m.live.bottom - m.hole.bottom) <= 4, `${at}: measured bottom inset ${m.live.bottom} is not within 4 px of the declared ${m.hole.bottom}`);
        console.log(`${at}: bottom inset measured ${m.live.bottom}, declared ${m.hole.bottom}`);
      }
    };
    const oneRow = (row, at) => check(new Set(row.map((b) => b.top)).size === 1 && row.every((b) => Math.abs(b.h - 48) <= 0.5), `${at}: the action row is one row of 48 px buttons ${JSON.stringify(row)}`);

    // 1. An offer I can answer: Tide gives 1 brick for 1 wood.
    let g = await load(game({ current: "p1" }));
    const from = g.players.find((p) => p.id === "p1");
    await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { timber: 1 }, g));
    await page.getByTestId("trade-toast").waitFor();
    await settle();
    let s = await readStack(page);
    let at = `${tag} offer`;
    check(s.line?.text === `${from.name}: give 1 wood, get 1 brick`, `${at}: the top line reads "${s.line?.text}", want "${from.name}: give 1 wood, get 1 brick"`);
    check(s.give?.text === "give 1 wood" && s.give.color === GIVE, `${at}: give is ${JSON.stringify(s.give)}, want "give 1 wood" in ${GIVE}`);
    check(s.get?.text === "get 1 brick" && s.get.color === GET, `${at}: get is ${JSON.stringify(s.get)}, want "get 1 brick" in ${GET}`);
    check(s.banner === null && s.event === null, `${at}: the status "${s.banner}" or the event "${s.event}" still shows beside the offer`);
    check(JSON.stringify(s.answers.map((b) => b.text)) === JSON.stringify(["No", "Yes"]), `${at}: the action row is ${JSON.stringify(s.answers.map((b) => b.text))}, want No, Yes`);
    check(s.answers[1]?.primary && !s.answers[0]?.primary, `${at}: Yes is the one primary button ${JSON.stringify(s.answers)}`);
    oneRow(s.answers, at);
    check(s.hand === 5 && s.handBox && s.line && s.answers[0] && s.line.bottom <= s.handBox.top + 1 && (v.width >= 768 && !v.touch ? s.answers[0].left >= s.handBox.right : s.answers[0].top >= s.handBox.bottom - 1), `${at}: the sentence is above the hand and the buttons ${v.touch ? "under" : "beside"} it ${JSON.stringify({ line: s.line, hand: s.handBox, row: s.answers[0] })}`);
    const deltas = await page.evaluate(() => [...document.querySelectorAll('[data-testid="offer-delta"]')].map((d) => d.textContent.trim()).sort());
    check(JSON.stringify(deltas) === JSON.stringify(["+1", "−1"]), `${at}: the hand marks ${JSON.stringify(deltas)}, want −1 and +1`);
    const marks = await handMarks(page);
    check(marks.length === 2 && marks.every((m) => !m.ring), `${at}: an offered hand column has a border ${JSON.stringify(marks)}`);
    check(marks.every((m) => m.above && !m.hit), `${at}: a hand tag is not above its column, clear of the symbol and number ${JSON.stringify(marks)}`);
    await rules(s, at);
    await shot("offer");
    if (v.full) {
      // Yes moves the goods.
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true }));
      await page.waitForFunction(() => !window.__emberisle.getState().offer);
      const after = await store(() => window.__emberisle.getState().state.players.find((p) => p.id === "p0").resources);
      check(after.timber === HAND.timber - 1 && after.clay === HAND.clay + 1, `${at}: Yes left the hand at ${JSON.stringify(after)}, want one wood less and one brick more`);
      await page.getByTestId("trade-outcome").waitFor();
      s = await readStack(page);
      check(s.outcome?.text === `${from.name} takes it.` || s.outcome?.text === "Ember takes it.", `${at}: the outcome reads "${s.outcome?.text}"`);
      // The one who said Yes is the taker, and that is Ember (p0) here. The line above also lets the asker's name through.
      check(s.outcome?.text === "Ember takes it.", `${at}: the outcome names the taker, Ember, not the asker ${from.name}: "${s.outcome?.text}"`);
      check(s.banner !== null && s.outcome && s.outcome.bottom <= (s.handBox?.top ?? 0) + 1, `${at}: the outcome sits in the top line, beside the status "${s.banner}" ${JSON.stringify(s.outcome)}`);
      // Another seat's turn has no action row, so the tray is shorter than the declared hole here, as it is at rest.
      await rules(s, `${at}, outcome`, false);
      // No closes it for me; the offer stays open for the table.
      g = await load(game({ current: "p1" }));
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { timber: 1 }, g));
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }));
      await page.getByTestId("trade-toast").waitFor({ state: "detached" });
      const no = await store(() => ({ declined: window.__emberisle.getState().declined, hand: window.__emberisle.getState().state.players.find((p) => p.id === "p0").resources }));
      check(no.declined.includes("p0") && no.hand.timber === HAND.timber && no.hand.clay === HAND.clay, `${at}: No left ${JSON.stringify(no)}`);
      s = await readStack(page);
      check(s.banner !== null && s.answers.length === 0, `${at}: after No the status is back and the row is gone ${JSON.stringify({ banner: s.banner, answers: s.answers })}`);

      // 2. An offer I cannot pay: Dismiss alone.
      g = await load(game({ current: "p1" }));
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { ore: 2 }, g));
      await page.getByTestId("trade-dismiss").waitFor();
      await settle();
      s = await readStack(page);
      at = `${tag} offer I cannot pay`;
      check(s.line?.text === `${from.name} is looking for 2 stone`, `${at}: the top line reads "${s.line?.text}"`);
      check(JSON.stringify(s.answers.map((b) => b.text)) === JSON.stringify(["Dismiss"]) && !s.answers[0].primary, `${at}: the action row is ${JSON.stringify(s.answers.map((b) => b.text))}, want Dismiss alone`);
      oneRow(s.answers, at);
      const why = await page.evaluate(() => ({ text: document.querySelector('[data-testid="trade-why"]')?.textContent, tied: document.querySelector('[data-testid="trade-dismiss"]').getAttribute("aria-describedby") === document.querySelector('[data-testid="trade-why"]')?.id }));
      check(why.text === "You need 2 more stone to accept" && why.tied, `${at}: the hidden reason is ${JSON.stringify(why)}`);
      await rules(s, at);
      await shot("offer-short");
      await press(page.getByTestId("trade-dismiss"));
      await page.getByTestId("trade-toast").waitFor({ state: "detached" });
      check((await store(() => window.__emberisle.getState().declined)).includes("p0"), `${at}: Dismiss did not decline`);

      // Focus return on Yes, No, Dismiss when Trade is present (#1592).
      g = await load(game());
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { timber: 1 }, g));
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true }));
      await page.waitForFunction(() => !window.__emberisle.getState().offer);
      await page.getByTestId("trade-outcome").waitFor();
      await page.waitForFunction(() => { const a = document.activeElement; const n = a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); return n === "Trade" || n === "End turn"; });
      const yesFocus = await activeName();
      check(yesFocus === "Trade" || yesFocus === "End turn", `${at}: after Yes focused "${yesFocus}", want Trade or End turn`);

      g = await load(game());
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { timber: 1 }, g));
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }));
      await page.getByTestId("trade-toast").waitFor({ state: "detached" });
      await page.waitForFunction(() => { const a = document.activeElement; const n = a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); return n === "Trade" || n === "End turn"; });
      const noFocus = await activeName();
      check(noFocus === "Trade" || noFocus === "End turn", `${at}: after No focused "${noFocus}", want Trade or End turn`);

      g = await load(game());
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { ore: 2 }, g));
      await press(page.getByTestId("trade-dismiss"));
      await page.getByTestId("trade-toast").waitFor({ state: "detached" });
      await page.waitForFunction(() => { const a = document.activeElement; const n = a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); return n === "Trade" || n === "End turn"; });
      const dismissFocus = await activeName();
      check(dismissFocus === "Trade" || dismissFocus === "End turn", `${at}: after Dismiss focused "${dismissFocus}", want Trade or End turn`);

      // Focus stays off Trade when a dialog is open, even if focus sits on body (#1592).
      g = await load(game());
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { timber: 1 }, g));
      await page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }).focus();
      await page.evaluate(() => window.__emberisle.setState({ howTo: true }));
      await page.locator('[role="dialog"]').waitFor({ state: "visible" });
      await page.evaluate(() => document.activeElement?.blur());
      await page.evaluate(() => window.__emberisle.setState({ offer: null }));
      await page.getByTestId("trade-toast").waitFor({ state: "detached" });
      await settle();
      const dialogFocus = await activeName();
      check(dialogFocus !== "Trade" && dialogFocus !== "End turn", `${at}: open dialog lost focus to "${dialogFocus}" when offer left`);
      await page.evaluate(() => window.__emberisle.setState({ howTo: false }));

      // Focus in chat input is left alone when an offer leaves (#1592).
      await page.evaluate(async () => {
        const { online } = await import("/src/components/game/chunks.ts");
        await online.prefetch();
        window.__emberisle.setState({ mode: "online", offer: null, declined: [], tradeOutcome: null });
      });
      const chatBtn = page.getByRole("button", { name: /^Open chat/ });
      await chatBtn.waitFor({ state: "visible" });
      await press(chatBtn);
      const chatInput = page.locator("#chat-input");
      await chatInput.waitFor({ state: "visible" });
      await chatInput.focus();
      check((await activeId()) === "chat-input", `${at}: chat input not initially focused`);

      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), offer("p1", { clay: 1 }, { timber: 1 }, g));
      await page.getByTestId("trade-toast").waitFor();
      await page.evaluate(() => window.__emberisle.setState({ offer: null }));
      await page.getByTestId("trade-toast").waitFor({ state: "detached" });
      await settle();
      const chatFocus = await activeId();
      check(chatFocus === "chat-input", `${at}: chat input lost focus when offer left`);
      await page.evaluate(() => window.__emberisle.setState({ mode: "practice", chatOpen: false }));
      console.log(`${tag} focus: Yes->${yesFocus}, No->${noFocus}, Dismiss->${dismissFocus}, chat->#${chatFocus}, dialog->kept`);
    }

    // 3. My own offer is out: who has said no, and Cancel.
    g = await load(game());
    await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: ["p2"] }), offer("p0", { timber: 1 }, { ore: 1 }, g));
    await page.getByTestId("trade-cancel").waitFor();
    await settle();
    s = await readStack(page);
    at = `${tag} my offer`;
    check(s.line?.text === "You offer 1 wood for 1 stone", `${at}: the top line reads "${s.line?.text}"`);
    const refuser = g.players.find((p) => p.id === "p2").name;
    check(s.wait === `${refuser.replace(/ \(bot\)$/, "")} said no`, `${at}: who said no reads "${s.wait}", want the name without "(bot)" and "said no"`);
    check(JSON.stringify(s.answers.map((b) => b.text)) === JSON.stringify(["Cancel"]) && !s.answers[0].primary, `${at}: the action row is ${JSON.stringify(s.answers.map((b) => b.text))}, want Cancel alone`);
    check(!s.buttons.some((b) => ["build-open", "Trade", "End turn"].includes(b.name)), `${at}: the turn's buttons show beside Cancel ${JSON.stringify(s.buttons.map((b) => b.name))}`);
    oneRow(s.answers, at);
    const mine = await handMarks(page);
    check(mine.length === 2 && mine.every((m) => !m.ring && m.above && !m.hit), `${at}: my offer's hand columns have a border or a tag on the symbol ${JSON.stringify(mine)}`);
    await rules(s, at);
    await shot("offer-mine");
    if (v.full) {
      await press(page.getByTestId("trade-cancel"));
      await page.waitForFunction(() => !window.__emberisle.getState().offer);
      await page.getByTestId("build-open").waitFor();
      s = await readStack(page);
      check(s.outcome?.text === "Nobody took it." && s.banner === "Your turn", `${at}: after Cancel the top line reads "${s.banner}" and "${s.outcome?.text}"`);
      await page.waitForFunction(() => { const a = document.activeElement; const n = a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); return n === "Trade" || n === "End turn"; });
      const cancelFocus = await activeName();
      check(cancelFocus === "Trade" || cancelFocus === "End turn", `${at}: after Cancel focused "${cancelFocus}", want Trade or End turn`);
      console.log(`${tag} focus: Cancel->${cancelFocus}`);
    }

    // 7. #1762 counter-offers (docs/design/counter-offers.md, slice 3), at 390x844, 844x390 and 1280x720. Tide is a person
    // here (no bot answers the counter), so each state holds while it is read.
    if (v.full) {
      const seatName = (g, id) => g.players.find((p) => p.id === id).name;
      const tide = (g) => { const p = g.players.find((p) => p.id === "p1"); p.kind = "human"; return p.name.replace(/ \(bot\)$/, ""); };
      const counterOffer = (give, want, g) => ({ ...offer("p1", give, want, g), counter: true });
      const marks = () => page.evaluate(() => [...document.querySelectorAll("[data-hud-stack] [data-offer]")].map((s) => `${s.querySelector('[data-testid="offer-delta"]').textContent.trim()} ${s.querySelector('[data-testid^="resource-"]').dataset.testid.slice(9)}`).sort());
      // A give or get phrase never breaks in the middle: each is one box on its line.
      const whole = () => page.evaluate(() => [...document.querySelectorAll("[data-hud-stack] .trade-line > b")].map((b) => ({ text: b.textContent, lines: new Set([...b.getClientRects()].map((r) => Math.round(r.top))).size })));
      const row = (s) => JSON.stringify(s.answers.map((b) => b.text));
      const sheet = () => page.evaluate(() => {
        const d = document.querySelector('[data-testid="counter-panel"]');
        if (!d) return null;
        const send = [...d.querySelectorAll("button")].find((b) => b.textContent.trim() === "Send counter");
        const why = d.querySelector('[data-testid="counter-why"]');
        const foot = d.querySelector("footer").getBoundingClientRect();
        const badges = (side) => [...d.querySelectorAll(`[data-testid="trade-${side}-row"] [data-testid="trade-badge"]`)].map((b) => `${b.textContent} ${b.closest(".trade-resource").dataset.testid.split("-").at(-1)}`).sort();
        return {
          title: d.querySelector("h2").textContent, height: Math.round(d.getBoundingClientRect().height * 10) / 10,
          sentence: d.querySelector('[data-testid="counter-preview"]').textContent.replace(/\s+/g, " ").trim(),
          send: send ? { disabled: send.disabled, w: send.getBoundingClientRect().width, h: send.getBoundingClientRect().height, described: send.getAttribute("aria-describedby") === why.id } : null,
          footWidth: foot.width - parseFloat(getComputedStyle(d.querySelector("footer")).paddingLeft) - parseFloat(getComputedStyle(d.querySelector("footer")).paddingRight),
          why: why.textContent, whyHeight: why.getBoundingClientRect().height,
          buttons: [...d.querySelectorAll("footer button")].map((b) => b.textContent.trim()),
          give: badges("give"), want: badges("want"),
          small: [...d.querySelectorAll("*")].filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && el.getBoundingClientRect().height > 1 && !el.closest(".sr-only") && parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => el.textContent.trim()),
          targets: [...d.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().height > 1).map((b) => { const r = b.getBoundingClientRect(); return { name: b.getAttribute("aria-label") ?? b.textContent.trim(), w: r.width, h: r.height }; }).filter((b) => b.w < 44 || b.h < 44),
          focus: d.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim() : null,
        };
      });
      // The quiet status in the action row sits on the buttons' centre line.
      const level = async (at) => {
        const m = await page.evaluate(() => {
          const row = document.querySelector("[data-hud-stack] .trade-answers");
          const mid = (el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
          const wait = row?.querySelector(".trade-wait");
          return wait ? { wait: mid(wait), buttons: [...row.querySelectorAll("button")].map(mid) } : null;
        });
        check(m && m.buttons.every((b) => Math.abs(b - m.wait) <= 1), `${at}: the status is off the buttons' centre line ${JSON.stringify(m)}`);
      };
      const sheetRules = (c, at) => {
        check(c.small.length === 0, `${at}: sheet text under 12 px: ${c.small.join("; ")}`);
        check(c.targets.length === 0, `${at}: sheet buttons under 44 px ${JSON.stringify(c.targets)}`);
        check(Math.abs(c.whyHeight - 20) <= 0.5, `${at}: the reason line is ${c.whyHeight} px, want 20`);
      };

      // 7a. An offer I can pay: No, Counter and Yes; Yes stays the primary button.
      const fresh = { mode: "ai", counters: [], counterUsed: [], counterClosed: null };
      g = game({ current: "p1" });
      let name = tide(g);
      await load(g, fresh);
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), counterOffer({ clay: 1 }, { timber: 1 }, g));
      await page.getByTestId("trade-counter").waitFor();
      await settle();
      s = await readStack(page);
      at = `${tag} counter: an offer I can pay`;
      check(s.line?.text === `${seatName(g, "p1")}: give 1 wood, get 1 brick`, `${at}: the top line reads "${s.line?.text}"`);
      check(row(s) === '["No","Counter","Yes"]', `${at}: the action row is ${row(s)}, want No, Counter, Yes`);
      // The picture shows Counter at rest, not under the pointer.
      if (!v.touch) await page.mouse.move(Math.round(v.width / 2), 4);
      check(s.answers[2]?.primary && !s.answers[0]?.primary && !s.answers[1]?.primary, `${at}: Yes is not the one primary button ${JSON.stringify(s.answers)}`);
      oneRow(s.answers, at);
      check(JSON.stringify(await marks()) === '["+1 clay","−1 timber"]', `${at}: the hand marks ${JSON.stringify(await marks())}`);
      await rules(s, at);
      console.log(`${at}: No, Counter, Yes are ${s.answers.map((b) => `${b.w}x${b.h}`).join(", ")}`);
      await shot("counter-offer");
      // Over a phone's open chat the card rides above the sheet: No, Counter and Yes drop under the line at full width.
      if (tag === "390x844") {
        await page.evaluate(async () => {
          const { online } = await import("/src/components/game/chunks.ts");
          await online.prefetch();
          window.__emberisle.setState({ mode: "online" });
        });
        const chatButton = page.getByRole("button", { name: /^Open chat/ });
        await chatButton.waitFor({ state: "visible" });
        await press(chatButton);
        await page.locator(".trade-above-chat .trade-answers").waitFor();
        await settle();
        const card = await page.evaluate(() => {
          const c = document.querySelector(".trade-above-chat");
          const line = c.querySelector(".trade-line").getBoundingClientRect();
          return { line: { bottom: line.bottom }, buttons: [...c.querySelectorAll(".trade-answers button")].map((b) => { const r = b.getBoundingClientRect(); return { text: b.textContent.trim(), w: r.width, h: r.height, top: r.top, whole: b.scrollWidth <= b.clientWidth }; }) };
        });
        const cat = `${tag} counter: an offer over the open chat`;
        check(card.buttons.map((b) => b.text).join() === "No,Counter,Yes" && card.buttons.every((b) => b.w >= 44 && b.h >= 44 && b.whole && b.top >= card.line.bottom), `${cat}: ${JSON.stringify(card)}`);
        console.log(`${cat}: No, Counter, Yes are ${card.buttons.map((b) => `${Math.round(b.w * 10) / 10}x${b.h}`).join(", ")}, under the line`);
        await shot("counter-offer-chat");
        await page.evaluate(() => { document.activeElement?.blur(); window.__emberisle.setState({ mode: "ai", chatOpen: false }); });
        await page.locator(".trade-above-chat").waitFor({ state: "detached" });
      }

      // 7b. The counter sheet starts with the offer's terms; Send counter is off until something changes.
      const counterButton = page.getByTestId("trade-counter");
      await press(counterButton);
      await page.getByTestId("counter-panel").waitFor();
      await sheetAtRest(page.getByTestId("counter-panel"));
      await page.waitForFunction(() => document.querySelector('[data-testid="counter-panel"] [data-testid="trade-badge"]'));
      await settle();
      at = `${tag} counter sheet`;
      let c = await sheet();
      check(c.title === "Counter", `${at}: the title reads "${c.title}"`);
      check(c.focus === "Close", `${at}: focus is on "${c.focus}", want the sheet's Close`);
      check(JSON.stringify(c.give) === '["−1 timber"]' && JSON.stringify(c.want) === '["+1 clay"]', `${at}: the sheet starts at Give ${JSON.stringify(c.give)}, Get ${JSON.stringify(c.want)}`);
      check(c.sentence === `To ${name}: Give 1 wood · Get 1 brick`, `${at}: the sentence reads "${c.sentence}"`);
      check(c.send?.disabled && c.why === "Change something first." && c.send.described, `${at}: Send counter ${JSON.stringify(c.send)}, reason "${c.why}"`);
      check(JSON.stringify(c.buttons) === '["Send counter"]' && Math.abs(c.send.w - c.footWidth) <= 1 && Math.abs(c.send.h - 48) <= 0.5, `${at}: the footer is ${JSON.stringify(c.buttons)}, Send counter ${c.send?.w} of ${c.footWidth} px wide`);
      sheetRules(c, at);
      const tall = c.height;
      await shot("counter-sheet");
      // An empty side.
      await press(page.getByTestId("trade-minus-give-timber"));
      await settle();
      c = await sheet();
      check(c.send.disabled && c.why === "Pick what to give and what to get." && c.height === tall, `${at}, Give empty: reason "${c.why}", off ${c.send.disabled}, height ${c.height} (was ${tall})`);
      check(c.sentence === `To ${name}: Get 1 brick`, `${at}, Give empty: the sentence reads "${c.sentence}"`);
      // Close sends nothing and answers nothing; focus goes back to Counter in the tray.
      await page.keyboard.press("Escape");
      await page.getByTestId("counter-panel").waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === "trade-counter");
      let st = await store(() => { const s = window.__emberisle.getState(); return { counters: s.counters.length, declined: s.declined, offer: !!s.offer }; });
      check(st.counters === 0 && st.declined.length === 0 && st.offer, `${at}: closing the sheet sent or answered something ${JSON.stringify(st)}`);
      // Again, from the start: give 1 wheat in place of 1 wood, and send.
      await press(counterButton);
      await page.getByTestId("counter-panel").waitFor();
      await sheetAtRest(page.getByTestId("counter-panel"));
      await page.waitForFunction(() => document.querySelector('[data-testid="counter-panel"] [data-testid="trade-badge"]'));
      check((await sheet()).give.join() === "−1 timber", `${at}: the sheet did not start again from the offer`);
      await press(page.getByTestId("trade-minus-give-timber"));
      await press(page.getByTestId("counter-panel").getByRole("button", { name: "More Wheat to give" }));
      await settle();
      c = await sheet();
      check(!c.send.disabled && c.why === "" && c.height === tall, `${at}, 1 wheat: Send counter is ${c.send.disabled ? "off" : "on"}, reason "${c.why}", height ${c.height} (was ${tall})`);
      check(c.sentence === `To ${name}: Give 1 wheat · Get 1 brick`, `${at}, 1 wheat: the sentence reads "${c.sentence}"`);
      await shot("counter-sheet-changed");
      await press(page.getByTestId("counter-panel").getByRole("button", { name: "Send counter" }));
      await page.getByTestId("counter-panel").waitFor({ state: "detached" });

      // 7c. My counter is out: "You counter", "Waiting for Tide", Take back.
      await page.getByTestId("trade-take-back").waitFor();
      await settle();
      s = await readStack(page);
      at = `${tag} counter: mine is out`;
      check(s.line?.text === "You counter: give 1 wheat, get 1 brick", `${at}: the top line reads "${s.line?.text}"`);
      check(s.give?.color === GIVE && s.give.text === "give 1 wheat" && s.get?.color === GET && s.get.text === "get 1 brick", `${at}: the give and get words ${JSON.stringify([s.give, s.get])}`);
      check(s.wait === `Waiting for ${name}`, `${at}: the status reads "${s.wait}"`);
      check(row(s) === '["Take back"]' && !s.answers[0].primary, `${at}: the action row is ${row(s)}`);
      await level(at);
      oneRow(s.answers, at);
      check(JSON.stringify(await marks()) === '["+1 clay","−1 grain"]', `${at}: the hand marks follow the counter ${JSON.stringify(await marks())}`);
      check(JSON.stringify(await whole()) === JSON.stringify([{ text: "give 1 wheat", lines: 1 }, { text: "get 1 brick", lines: 1 }]), `${at}: a phrase breaks ${JSON.stringify(await whole())}`);
      await page.waitForFunction(() => document.activeElement?.dataset?.testid === "trade-take-back");
      st = await store(() => { const s = window.__emberisle.getState(); return { c: s.counters.map((c) => ({ by: c.by, give: c.give, want: c.want })), log: s.gameLog.at(-1)?.text }; });
      check(JSON.stringify(st.c) === JSON.stringify([{ by: "p0", give: { clay: 1 }, want: { grain: 1 } }]), `${at}: the store holds ${JSON.stringify(st.c)}`);
      check(st.log === `Ember counters ${name}: 1 wheat for 1 brick.`, `${at}: the game log reads "${st.log}"`);
      await rules(s, at);
      await shot("counter-sent");
      // Escape in the tray answers no counter.
      await page.keyboard.press("Escape");
      await settle();
      st = await store(() => ({ c: window.__emberisle.getState().counters.length, declined: window.__emberisle.getState().declined }));
      check(st.c === 1 && st.declined.length === 0, `${at}: Escape answered something ${JSON.stringify(st)}`);
      // 7d. Take back: the first offer again, with No and Yes. Counter is gone.
      await press(page.getByTestId("trade-take-back"));
      await page.waitForFunction(() => window.__emberisle.getState().counters.length === 0);
      await settle();
      s = await readStack(page);
      at = `${tag} counter: taken back`;
      check(s.line?.text === `${seatName(g, "p1")}: give 1 wood, get 1 brick` && row(s) === '["No","Yes"]', `${at}: the tray reads "${s.line?.text}" ${row(s)}`);
      check(JSON.stringify(await marks()) === '["+1 clay","−1 timber"]', `${at}: the hand marks ${JSON.stringify(await marks())}`);
      check((await store(() => window.__emberisle.getState().gameLog.at(-1)?.text)) === `Ember counters ${name}: 1 wheat for 1 brick.`, `${at}: Take back added a log line`);
      await rules(s, at);
      await shot("counter-taken-back");

      // 7e. Tide said no: "Tide said no" for 2.5 s, then the first offer with No and Yes.
      await page.evaluate(() => { const s = window.__emberisle.getState(); window.__emberisle.setState({ counterClosed: { tradeId: s.offer.tradeId, counterId: "proof-c9", by: "p0", why: "no" } }); });
      await settle();
      s = await readStack(page);
      at = `${tag} counter: refused`;
      check(s.line?.text === `${name} said no` && row(s) === '["No","Yes"]', `${at}: the tray reads "${s.line?.text}" ${row(s)}`);
      await rules(s, at);
      await shot("counter-refused");
      await page.waitForTimeout(2600);
      s = await readStack(page);
      check(s.line?.text === `${seatName(g, "p1")}: give 1 wood, get 1 brick` && row(s) === '["No","Yes"]', `${at}, after 2.5 s: the tray reads "${s.line?.text}" ${row(s)}`);

      // 7f. An offer I cannot pay: Dismiss and Counter. The sheet names what I lack.
      g = game({ current: "p1" });
      name = tide(g);
      await load(g, fresh);
      await page.evaluate((o) => window.__emberisle.setState({ offer: o, declined: [] }), counterOffer({ clay: 1 }, { ore: 2 }, g));
      await page.getByTestId("trade-dismiss").waitFor();
      await settle();
      s = await readStack(page);
      at = `${tag} counter: an offer I cannot pay`;
      check(s.line?.text === `${seatName(g, "p1")} is looking for 2 stone` && row(s) === '["Dismiss","Counter"]', `${at}: the tray reads "${s.line?.text}" ${row(s)}`);
      check(s.answers.every((b) => !b.primary), `${at}: a primary button ${JSON.stringify(s.answers)}`);
      oneRow(s.answers, at);
      await rules(s, at);
      await shot("counter-offer-short");
      await press(page.getByTestId("trade-counter"));
      await page.getByTestId("counter-panel").waitFor();
      await sheetAtRest(page.getByTestId("counter-panel"));
      await page.waitForFunction(() => document.querySelector('[data-testid="counter-panel"] [data-testid="trade-badge"]'));
      await press(page.getByTestId("counter-panel").getByRole("button", { name: "More Brick to want" }));
      await settle();
      c = await sheet();
      at = `${tag} counter sheet, short`;
      check(c.send.disabled && c.why === "You need 2 more stone." && c.height === tall, `${at}: reason "${c.why}", off ${c.send.disabled}, height ${c.height} (was ${tall})`);
      check(c.sentence === `To ${name}: Give 2 stone · Get 2 brick`, `${at}: the sentence reads "${c.sentence}"`);
      sheetRules(c, at);
      await shot("counter-sheet-short");
      // 7g. The offer closes while the sheet is open: the sheet closes and the tray shows the outcome line.
      await page.evaluate(() => window.__emberisle.setState({ offer: null, tradeOutcome: "Nobody took it.", tradeTaker: null }));
      await page.getByTestId("counter-panel").waitFor({ state: "detached" });
      await page.getByTestId("trade-outcome").waitFor();
      check((await readStack(page)).outcome?.text === "Nobody took it.", `${tag} counter: the outcome line is missing after the offer closed under the sheet`);

      // 7h. The asker: "Tide counters: give 1 wood, get 1 wheat" with Tide's dot, No and Yes.
      g = game();
      name = tide(g);
      await load(g, { ...fresh, counterUsed: ["p1"] });
      const mineOffer = { ...offer("p0", { timber: 1 }, { ore: 1 }, g), counter: true };
      const ctr = (id, by, give, want) => ({ tradeId: mineOffer.tradeId, counterId: id, by, name: g.players.find((p) => p.id === by).name.replace(/ \(bot\)$/, ""), give, want });
      await page.evaluate(([o, cs]) => window.__emberisle.setState({ offer: o, declined: [], counters: cs }), [mineOffer, [ctr("c1", "p1", { timber: 1 }, { grain: 1 })]]);
      await page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true }).waitFor();
      await settle();
      s = await readStack(page);
      at = `${tag} counter: the asker`;
      check(s.line?.text === `${name} counters: give 1 wood, get 1 wheat`, `${at}: the top line reads "${s.line?.text}"`);
      check(s.give?.color === GIVE && s.get?.color === GET, `${at}: the give and get colours ${JSON.stringify([s.give, s.get])}`);
      const dot = await page.evaluate(() => { const d = document.querySelector("[data-hud-stack] .trade-line > span[aria-hidden]"); return d ? getComputedStyle(d).backgroundColor : null; });
      const tideDot = await page.evaluate(() => { const p = document.createElement("i"); p.style.color = window.__emberisle.getState().state.players.find((p) => p.id === "p1").color; document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; });
      check(dot === tideDot, `${at}: the line's dot is ${dot}, want ${name}'s ${tideDot}`);
      check(row(s) === '["No","Yes"]' && s.answers[1].primary && s.wait === null, `${at}: the action row is ${row(s)}, status "${s.wait}"`);
      oneRow(s.answers, at);
      check(JSON.stringify(await marks()) === '["+1 grain","−1 timber"]', `${at}: the hand marks follow the counter ${JSON.stringify(await marks())}`);
      await rules(s, at);
      await shot("counter-asker");
      // #2182: upright, in the system face and in DejaVu Sans (the wide face CI's Chromium falls back to, and a player's may be) at
      // 390x844 and 360x800: a name of 5 letters or fewer shows whole, a longer one at least its first 3 letters; when the
      // line still does not fit, it takes a second row inside the top line's 32 px, so the tray keeps its declared height (within 4 px).
      if (v.touch && v.height > v.width && !v.insets) {
        const long = "W".repeat(16);
        const cases = [["default", name, { timber: 1 }, { grain: 1 }, "give 1 wood, get 1 wheat"], ["long", long, { timber: 1 }, { grain: 1 }, "give 1 wood, get 1 wheat"], ["long-stone", long, { ore: 1 }, { wool: 1 }, "give 1 stone, get 1 sheep"]];
        for (const face of ["system", "DejaVu Sans"]) {
          const wide = face === "system" ? null : await page.addStyleTag({ content: 'html, body, #root { font-family: "DejaVu Sans", sans-serif !important; }' });
          for (const [width, height] of [[390, 844], [360, 800]]) {
            await page.setViewportSize({ width, height });
            for (const [pic, who, give, want, words] of cases) {
              await page.evaluate((cs) => window.__emberisle.setState({ counters: cs }), [{ ...ctr("c1", "p1", give, want), name: who }]);
              await settle();
              await settle();
              const w = await readStack(page);
              const n = await page.evaluate(() => {
                const l = document.querySelector("[data-hud-stack] .trade-line");
                const b = l.querySelector("bdi");
                // A cut name shows its first 3 letters and the ellipsis at least: the floor is that text's width (data-head).
                const span = b.querySelector("span");
                const floor = (() => { if (!b.dataset.head) return 0; const c = document.createElement("i"); c.style.cssText = "position:absolute;white-space:pre;visibility:hidden;font-style:normal"; c.textContent = `${b.dataset.head}…`; l.append(c); const w = c.getBoundingClientRect().width; c.remove(); return w; })();
                return { rows: Math.round(l.getBoundingClientRect().height / parseFloat(getComputedStyle(l).lineHeight)), top: l.parentElement.getBoundingClientRect().height, whole: span.scrollWidth <= span.clientWidth + 0.5, three: b.dataset.head?.length === 3 && span.clientWidth + 0.5 >= floor, name: Math.round(b.getBoundingClientRect().width) };
              });
              const at2 = `${width}x${height} counter: the asker, ${who.length}-letter name, ${words}, ${face} face`;
              console.log(`${at2}: ${n.rows} row(s), top line ${n.top} px, name ${n.name} px, ${n.whole ? "whole" : n.three ? "first 3 letters and an ellipsis" : "CUT BELOW 3 LETTERS"}`);
              check(w.line?.text === `${who} counters: ${words}`, `${at2}: the line reads "${w.line?.text}"`);
              // The hidden copy that sizes a cut name stays out of what a screen reader hears.
              const heard = await page.locator("[data-hud-stack] .trade-line").ariaSnapshot();
              // The line's parts are flex items, so the snapshot sets a space before the comma; the name is heard once and whole.
              check(heard.replace(" ,", ",") === `- paragraph: "${who} counters: ${words}"`, `${at2}: the line is heard as ${JSON.stringify(heard)}`);
              check(who.length <= 5 ? n.whole : n.whole || n.three, `${at2}: the name shows under 3 letters ${JSON.stringify(n)}`);
              check(w.rect.right <= width && w.rect.bottom <= height, `${at2}: the stack ${JSON.stringify(w.rect)} leaves the viewport`);
              await rules(w, at2);
              if (SHOTS) await page.screenshot({ path: `${SHOT_DIR}/counter-asker-${pic}-${wide ? "dejavu" : "system"}-${width}x${height}.png` });
            }
          }
          await wide?.evaluate((el) => el.remove());
        }
        await page.setViewportSize({ width: v.width, height: v.height });
        await page.evaluate((cs) => window.__emberisle.setState({ counters: cs }), [ctr("c1", "p1", { timber: 1 }, { grain: 1 })]);
        await settle();
      }
      // Escape in the tray answers no counter.
      await page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }).focus();
      await page.keyboard.press("Escape");
      await settle();
      check((await store(() => window.__emberisle.getState().counters.length)) === 1, `${at}: Escape answered the counter`);
      // Two counters: the oldest, and "1 of 2".
      await page.evaluate((cs) => window.__emberisle.setState({ counters: cs, counterUsed: ["p1", "p2"] }), [ctr("c1", "p1", { timber: 1 }, { grain: 1 }), ctr("c2", "p2", { clay: 1 }, { wool: 1 })]);
      await settle();
      s = await readStack(page);
      at = `${tag} counter: two waiting`;
      check(s.line?.text === `${name} counters: give 1 wood, get 1 wheat` && s.wait === "1 of 2" && row(s) === '["No","Yes"]', `${at}: the tray reads "${s.line?.text}", "${s.wait}" ${row(s)}`);
      await level(at);
      await rules(s, at);
      await shot("counter-asker-two");
      // No: the next counter.
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }));
      await page.waitForFunction(() => window.__emberisle.getState().counters.length === 1);
      await settle();
      s = await readStack(page);
      const dune = seatName(g, "p2").replace(/ \(bot\)$/, "");
      check(s.line?.text === `${dune} counters: give 1 brick, get 1 sheep` && s.wait === null, `${at}, after No: the tray reads "${s.line?.text}", "${s.wait}"`);
      check(JSON.stringify(await marks()) === '["+1 wool","−1 clay"]', `${at}, after No: the hand marks ${JSON.stringify(await marks())}`);
      // A counter I cannot pay: Yes is off, with the reason for screen readers.
      await page.evaluate((cs) => window.__emberisle.setState({ counters: cs }), [ctr("c3", "p3", { ore: 3 }, { wool: 1 })]);
      await settle();
      s = await readStack(page);
      at = `${tag} counter: the asker cannot pay`;
      const yes = await page.evaluate(() => { const b = [...document.querySelectorAll("[data-hud-stack] .trade-answers button")].at(-1); return { off: b.getAttribute("aria-disabled"), why: document.getElementById(b.getAttribute("aria-describedby"))?.textContent }; });
      check(yes.off === "true" && yes.why === "You need 3 more stone" && !s.answers[1].primary, `${at}: Yes is ${JSON.stringify(yes)} ${JSON.stringify(s.answers[1])}`);
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true }));
      await settle();
      check((await store(() => window.__emberisle.getState().counters.length)) === 1, `${at}: the off Yes answered`);
      await rules(s, at);
      await shot("counter-asker-short");
      // No on the last counter: my offer again with Cancel.
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "No", exact: true }));
      await page.getByTestId("trade-cancel").waitFor();
      s = await readStack(page);
      check(s.line?.text === "You offer 1 wood for 1 stone" && row(s) === '["Cancel"]', `${tag} counter: after the last No the tray reads "${s.line?.text}" ${row(s)}`);
      // Yes: the counter's goods move, and "Tide takes it."
      await page.evaluate((cs) => window.__emberisle.setState({ counters: cs }), [ctr("c4", "p1", { timber: 1 }, { grain: 1 })]);
      await press(page.getByTestId("trade-toast").getByRole("button", { name: "Yes", exact: true }));
      await page.getByTestId("trade-outcome").waitFor();
      s = await readStack(page);
      // The outcome line lasts 2.5 s, so this picture does not wait for the hand's +1 and −1 flash to clear.
      if (SHOTS) await page.screenshot({ path: `${SHOT_DIR}/counter-asker-taken-${tag}.png` });
      const hand = await store(() => window.__emberisle.getState().state.players.find((p) => p.id === "p0").resources);
      check(hand.timber === HAND.timber - 1 && hand.grain === HAND.grain + 1 && hand.ore === HAND.ore && s.outcome?.text === `${seatName(g, "p1")} takes it.`, `${tag} counter: Yes left ${JSON.stringify(hand)}, "${s.outcome?.text}"`);
      console.log(`${tag}: counter states (offer, sheet, out, taken back, refused, cannot pay, asker, two, asker short, Yes) read as designed`);
    }

    // 4. A discard: 4 of 8.
    g = await load(game({ hand: EIGHT, phase: "discard", patch: (g) => { g.wayfarerMode = "off"; g.discardNeeded = { p0: 4 }; } }));
    const pick = page.getByTestId("discard-pick");
    await pick.waitFor();
    await settle();
    s = await readStack(page);
    at = `${tag} discard`;
    check(s.banner === "Discard 4: pick 4 more", `${at}: the status reads "${s.banner}", want "Discard 4: pick 4 more"`);
    check(s.hand === 0 && s.tokens.length === 5 && s.tokens.every((t) => +t.owned === EIGHT[t.kind]), `${at}: five tokens with the counts held take the hand's place ${JSON.stringify({ hand: s.hand, tokens: s.tokens })}`);
    check(s.tokens.every((t) => t.w >= 44 && t.h >= 44), `${at}: a token is under 44 px ${JSON.stringify(s.tokens)}`);
    check(s.discard.length === 1 && s.discard[0].text === "Discard 4" && s.discard[0].disabled && !s.discard[0].primary, `${at}: one Discard 4 button, off ${JSON.stringify(s.discard)}`);
    // #1595 (q1597-tray-polish, D): each token's symbol is in the same colour as the hand's symbol for that good, not the token's ink.
    check(s.tokens.every((t) => t.handIcon && t.icon === t.handIcon && t.icon !== t.ink), `${at}: a token's symbol is not the hand's colour ${JSON.stringify(s.tokens.map(({ kind, icon, handIcon, ink }) => ({ kind, icon, handIcon, ink })))}`);
    await rules(s, at);
    await shot("discard");
    const add = async (kind) => press(pick.getByTestId(`discard-${kind}`));
    await add("timber");
    await add("timber");
    await add("clay");
    await settle();
    s = await readStack(page);
    check(s.banner === "Discard 4: pick 1 more" && s.discard[0].disabled, `${at}: after three taps the status reads "${s.banner}" and Discard is ${s.discard[0].disabled ? "off" : "on"}`);
    check(s.count === "Pick 1 more", `${at}: after three taps the screen-reader count reads "${s.count}", want "Pick 1 more"`);
    check(s.tokens.find((t) => t.kind === "timber").badge === "−2" && s.tokens.find((t) => t.kind === "clay").badge === "−1", `${at}: the badges read ${JSON.stringify(s.tokens.map((t) => t.badge))}`);
    await add("grain");
    await settle();
    s = await readStack(page);
    check(s.banner === "Discard 4: ready" && !s.discard[0].disabled && s.discard[0].primary, `${at}: at four the status reads "${s.banner}" and Discard is ${JSON.stringify(s.discard[0])}`);
    check(s.count === "Ready", `${at}: at four the screen-reader count reads "${s.count}", want "Ready"`);
    const minus = s.buttons.filter((b) => /^discard-back-/.test(b.name));
    check(minus.length === 5 && minus.every((m) => m.bottom <= s.discard[0].top || m.right <= s.discard[0].left), `${at}: a take-back button's target overlaps Discard ${JSON.stringify({ minus, discard: s.discard[0] })}`);
    check(minus.every((m) => m.w >= 44 && m.h >= 44), `${at}: a take-back target is under 44 px ${JSON.stringify(minus)}`);
    check(minus.every((m) => s.tokens.every((t) => m.bottom <= t.top || m.top >= t.bottom || m.right <= t.left || m.left >= t.right)), `${at}: a take-back target overlaps a number ${JSON.stringify({ minus, tokens: s.tokens })}`);
    const pickedDot = await lineDot(page);
    check(!pickedDot.shown || pickedDot.seat, `${at}: the top line has a dot that is no seat's colour ${JSON.stringify(pickedDot)}`);
    check(s.tokens.every((t) => t.icon === t.handIcon && t.icon !== t.ink), `${at}, picked: a token's symbol is not the hand's colour ${JSON.stringify(s.tokens.map(({ kind, icon, handIcon }) => ({ kind, icon, handIcon })))}`);
    await rules(s, `${at}, picked`);
    await shot("discard-picked");
    // A fifth tap adds nothing.
    await add("grain");
    await add("ore");
    check((await readStack(page)).banner === "Discard 4: ready", `${at}: a tap past the count changed the status to ${(await readStack(page)).banner}`);
    // Undo: the minus takes one back and turns Discard off again.
    await press(page.getByTestId("discard-back-clay"));
    await settle();
    s = await readStack(page);
    check(s.banner === "Discard 4: pick 1 more" && s.discard[0].disabled && s.tokens.find((t) => t.kind === "clay").badge === null, `${at}: after the take-back the status reads "${s.banner}" ${JSON.stringify(s.discard[0])}`);
    check(s.count === "Pick 1 more", `${at}: after the take-back the screen-reader count reads "${s.count}", want "Pick 1 more"`);
    if (v.full) {
      await add("ore");
      await press(pick.getByRole("button", { name: "Discard 4" }));
      await page.waitForFunction(() => window.__emberisle.getState().state.phase !== "discard");
      const left = await store(() => window.__emberisle.getState().state.players.find((p) => p.id === "p0").resources);
      check(JSON.stringify(left) === JSON.stringify({ timber: 1, clay: 2, wool: 0, grain: 1, ore: 0 }), `${at}: the discard left ${JSON.stringify(left)}, want 2 wood, 1 wheat and 1 stone gone`);
      await pick.waitFor({ state: "detached" });
      check((await readStack(page)).hand === 5, `${at}: the hand is back after the discard`);
      await page.waitForFunction(() => { const a = document.activeElement; const n = a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); return n === "Trade" || n === "End turn"; });
      const discardFocus = await activeName();
      check(discardFocus === "Trade" || discardFocus === "End turn", `${at}: after Discard focused "${discardFocus}", want Trade or End turn`);
      console.log(`${tag} focus: Discard->${discardFocus}`);
    }

    // 5. Take-from: one button per seat.
    const takeFrom = async (at) => {
      const { g, hexId, targets } = robberGame({ hotseat });
      await load(g);
      await page.evaluate((id) => window.__emberisle.getState().pickHex(id), hexId);
      const group = page.getByRole("group", { name: "The wayfarer takes a card" });
      await group.waitFor();
      await settle();
      const s = await readStack(page);
      const names = targets.map((id) => g.players.find((p) => p.id === id).name.replace(/ \(bot\)$/, ""));
      check(s.banner === "Take from whom?", `${at}: the status reads "${s.banner}", want "Take from whom?"`);
      check(JSON.stringify(s.takes.map((b) => b.text.replace(/\d+$/, ""))) === JSON.stringify(names) && s.takes.every((b) => b.dot && !b.primary && Math.abs(b.h - 48) <= 0.5), `${at}: the action row is ${JSON.stringify(s.takes)}, want one 48 px button per seat with its dot: ${names.join(", ")}`);
      check(s.buttons.filter((b) => !/^resource-/.test(b.name)).length === names.length, `${at}: other buttons show beside the seats ${JSON.stringify(s.buttons.map((b) => b.name))}`);
      check(s.takes.every((b) => !/\(bot\)/.test(b.text) && /\d$/.test(b.text)), `${at}: a take-from button says "(bot)" or shows no card count ${JSON.stringify(s.takes.map((b) => b.text))}`);
      const takeDot = await lineDot(page);
      check(!takeDot.shown || takeDot.seat, `${at}: the top line has a dot that is no seat's colour ${JSON.stringify(takeDot)}`);
      await rules(s, at);
      await shot(hotseat ? "take-from-hotseat" : "take-from");
      const before = sum(g.players.find((p) => p.id === targets[1]).resources);
      await press(group.getByRole("button", { name: new RegExp(`^${names[1]}, \\d+ cards$`) }));
      await page.waitForFunction(() => window.__emberisle.getState().state.phase === "main");
      const after = await page.evaluate((id) => { const st = window.__emberisle.getState(); const p = st.state.players.find((x) => x.id === id); return { robber: st.state.robberHex, cards: Object.values(p.resources).reduce((a, b) => a + b, 0), pending: st.pendingSteal, mine: Object.values(st.state.players.find((x) => x.id === "p0").resources).reduce((a, b) => a + b, 0) }; }, targets[1]);
      check(after.robber === hexId && after.cards === before - 1 && after.pending === null && after.mine === sum(HAND) + 1, `${at}: the pick left ${JSON.stringify(after)}, want the wayfarer on ${hexId} and one good from ${names[1]}`);
      if (!hotseat) {
        await group.waitFor({ state: "detached" });
        await page.waitForFunction(() => { const a = document.activeElement; const n = a?.dataset?.testid ?? a?.getAttribute("aria-label") ?? a?.textContent?.trim()?.slice(0, 24); return n === "Trade" || n === "End turn"; });
        const takeFocus = await activeName();
        check(takeFocus === "Trade" || takeFocus === "End turn", `${at}: after take-from focused "${takeFocus}", want Trade or End turn`);
        console.log(`${tag} focus: take-from->${takeFocus}`);
      }
    };
    await takeFrom(`${tag} take-from`);

    // 6. Hotseat, where it differs: the seat that owes is named and picks from its own goods.
    if (v.tag === "390x844" || (SHOTS && v.tag !== "430x932")) {
      hotseat = true;
      g = await load(game({ hotseat, phase: "discard", patch: (g) => { g.discardNeeded = { p1: 4 }; g.players.find((p) => p.id === "p1").resources = { ...EIGHT }; } }));
      const owes = g.players.find((p) => p.id === "p1").name;
      await pick.waitFor();
      await settle();
      s = await readStack(page);
      at = `${tag} hotseat discard`;
      check(s.banner === `Discard 4: pick 4 more · ${owes}`, `${at}: the status reads "${s.banner}", want "Discard 4: pick 4 more · ${owes}"`);
      check(s.tokens.length === 5 && s.tokens.every((t) => +t.owned === EIGHT[t.kind]) && s.hand === 0, `${at}: the tokens show ${owes}'s goods ${JSON.stringify(s.tokens)}`);
      check(s.tokens.every((t) => t.owned === "0" || t.icon !== t.ink), `${at}: a held good's symbol is in the token's ink, not its colour ${JSON.stringify(s.tokens.map(({ kind, icon, ink }) => ({ kind, icon, ink })))}`);
      await rules(s, at);
      await shot("discard-hotseat");
      for (const k of ["timber", "timber", "timber", "clay"]) await add(k);
      await press(pick.getByRole("button", { name: "Discard 4" }));
      await page.waitForFunction(() => window.__emberisle.getState().state.phase !== "discard");
      const left = await store(() => window.__emberisle.getState().state.players.find((p) => p.id === "p1").resources);
      check(JSON.stringify(left) === JSON.stringify({ timber: 0, clay: 1, wool: 0, grain: 2, ore: 1 }), `${at}: the discard left ${owes} ${JSON.stringify(left)}`);
      await takeFrom(`${tag} hotseat take-from`);
    }
    console.log(`${tag}: offers (answer, cannot pay, mine), discard and take-from read in the tray`);
    await ctx.close();
  }
  check(errors.length === 0, `page errors:\n${errors.join("\n")}`);
  if (failures.length) throw new Error(`${failures.length} check(s) failed`);
  console.log(`tray-offers-prove: ok${SHOTS ? `, pictures in ${SHOT_DIR}` : ""}`);
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
