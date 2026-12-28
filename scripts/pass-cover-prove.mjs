// #3262: in pass and play the next seat's hand waits under "Pass to <seat>" until that seat taps "Show my hand".
//   1. At every supported size, and at 200% text on the smallest phones: End turn brings the cover, no hand is drawn before the
//      tap, the second tap of a double tap opens nothing, all of the cover fits, and the tray keeps the size it has after the tap.
//   2. Every change of hands has one: each discard on another seat's turn, then back to the roller. Under it no place on the
//      island is lit, the seat's menu does not name its fortunes and its hidden points do not show. A roller's own discard has none.
//      While another seat discards, on a phone and a wide screen, the cards, the menus and the Fortune tray are that seat's: the
//      roller's fortunes, hidden points and own total can be read nowhere. Costs shows no goods under the cover, then that seat's.
//   3. A reload and Continue game start at the cover. No other hand is ever drawn.
//   4. The opening, a trade or a purchase in a turn, a finished game, a practice game and an online table have none.
// The real host serves the built game. SHOTS=<dir> saves the screens.
// Run: npm run build, then npm run pass-cover-prove
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "./proof-browser.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { RESOURCES } from "../src/lib/game/types.ts";

const STEP_MS = 20_000;
const { SHOTS } = process.env;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 700)}`}`);
  if (!ok) failed++;
};

const VIEWS = [
  { width: 390, height: 844 },
  { width: 844, height: 390 },
  { width: 320, height: 568 },
  { width: 568, height: 320, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
  { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 1280, height: 720, desk: true },
  { width: 320, height: 568, text: 200 },
  { width: 568, height: 320, text: 200, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
];

// Dice come from crypto, so the same row of numbers every run.
function steer() {
  let a = 3262;
  crypto.getRandomValues = (buf) => {
    for (let i = 0; i < buf.length; i++) {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      buf[i] = t ^ (t >>> 14);
    }
    return buf;
  };
}
const owing = (g) => g.players.filter((p) => (g.discardNeeded[p.id] ?? 0) > 0).map((p) => p.id);
const holder = (g) => (g.phase === "discard" ? owing(g)[0] : g.current);
const move = (g) => applyAction(g, holder(g), chooseBotAction(g, holder(g))).state;
function find(want) {
  steer();
  for (let seed = 1; seed < 200; seed++) {
    let g = createGame({ humans: ["Ember", "Seat 2", "Seat 3", "Seat 4"].map((name) => ({ name })), bots: 0, seed });
    for (let n = 0; g.phase !== "over" && n < 5000; n++) {
      if (want(g)) return g;
      g = move(g);
    }
  }
  throw new Error("no such state");
}
const seat = (g, id) => g.players.find((p) => p.id === id);
const bag = (p) => Object.values(p.resources).join(" ");
const after = (g) => g.players[(g.players.findIndex((p) => p.id === g.current) + 1) % 4];
const apart = (g) => new Set(g.players.map(bag)).size === 4;
const MAIN = find((g) => g.phase === "main" && g.turn > 16 && apart(g) && Object.values(after(g).hidden).some(Boolean));
// The next seat holds a hidden point too, which only its own view may count.
after(MAIN).hidden.vp += 1;
const SEVEN = find((g) => g.phase === "discard" && owing(g).length > 1 && !owing(g).includes(g.current) && apart(g));
// Both hold fortunes and hidden points, and not as many: the roller five, the first seat to discard two.
for (const [id, knight, vp] of [[SEVEN.current, 3, 2], [owing(SEVEN)[0], 1, 1]]) Object.assign(seat(SEVEN, id).hidden, { knight, road: 0, plenty: 0, monopoly: 0, vp });
const OWN = find((g) => g.phase === "discard" && owing(g).length === 1 && owing(g)[0] === g.current);

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));
if (!existsSync(`${DIST}index.html`)) {
  console.log("FAIL no dist/index.html: run npm run build first");
  process.exit(1);
}
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-pass-cover-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", DIST, ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: path.join(rooms, "results") },
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(rooms, { recursive: true, force: true, maxRetries: 5 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const port = await new Promise((resolve, reject) => {
  host.once("exit", (c) => reject(new Error(`host exit ${c}`)));
  host.stdout.on("data", (d) => /listening (\d+)/.test(String(d)) && resolve(/listening (\d+)/.exec(String(d))[1]));
});
const URL_ = `http://127.0.0.1:${port}/`;
const browser = await chromium.launch({ saved: true, cover: true });
const errors = [];

async function open({ width, height, desk, insets, text } = VIEWS[0]) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: !desk, isMobile: !desk, deviceScaleFactor: SHOTS ? 2 : 1, reducedMotion: "reduce" });
  await context.addInitScript(([draws, text]) => {
    // This proof reads the page, not the island, so the software GL draws nothing.
    if (!draws) for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    if (text) addEventListener("DOMContentLoaded", () => document.documentElement.style.setProperty("font-size", `${text}%`, "important"));
    // Every hand a person could see on this page, the discard's picker included.
    window.__hands = new Set();
    window.__hand = () => {
      const at = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: false }));
      const counts = at('[data-testid="hand-dock"]').map((el) => `hand ${el.dataset.seat}`);
      return [...counts, ...at('[data-testid="discard-pick"]').map(() => "discard")].join(", ");
    };
    new MutationObserver(() => {
      const hand = window.__hand();
      if (hand) window.__hands.add(hand);
    }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
  }, [!!SHOTS, text]);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  await page.goto(URL_);
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
const cover = (page) => page.getByTestId("pass-cover");
const inPlay = (page) => page.waitForFunction(() => window.__emberisle?.getState().screen === "play" && window.__emberisle.getState().state, null, { timeout: STEP_MS });
// `seen` is the seat that has the device.
async function start(page, g, seen, kind = "Pass and play") {
  await button(page, kind).click();
  await inPlay(page);
  if (g) await put(page, g, seen);
}
const put = (page, g, seen) =>
  page.evaluate(([g, seen]) => {
    window.__emberisle.setState({ state: g, seen, gameLog: g.log.map((text, at) => ({ at, text })) });
  }, [g, seen]);
const hands = (page) => page.evaluate(() => [...window.__hands]);
const forget = (page) => page.evaluate(() => window.__hands.clear());
// From the next press on: until then the seat that ends its turn has its own hand up.
const forgetOnPress = (page) => page.evaluate(() => addEventListener("click", () => window.__hands.clear(), { capture: true, once: true }));
const still = (page) => page.waitForTimeout(500);
const look = (page) =>
  page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom].map(Math.round);
    };
    const tray = document.querySelector("[data-hud-stack]");
    const c = document.querySelector('[data-testid="pass-cover"]');
    const seen = (el) => el.checkVisibility({ checkVisibilityCSS: true });
    return {
      tray: box(tray),
      hand: window.__hand(),
      says: c?.innerText.replace(/\s+/g, " ").trim(),
      parts: c ? [...c.children].map(box) : [],
      clipped: c ? c.scrollHeight > c.clientHeight || c.scrollWidth > c.clientWidth : null,
      // Whatever else the tray comes to say ("While you waited" sums up a hand, #3236), none of it is read past the cover.
      past: [...tray.querySelectorAll("*")].filter((el) => !c?.contains(el) && [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && seen(el)).map((el) => el.textContent.trim()),
      buttons: [...tray.querySelectorAll("button")].filter(seen).map((b) => b.textContent.trim()),
      view: [innerWidth, innerHeight],
      lit: Object.values(window.__emberisle.getState().highlights()).flat().length,
    };
  });
const inside = ([l, t, r, b], [L, T, R, B]) => l >= L && t >= T && r <= R && b <= B;
const wording = (p) => `Pass to ${p.name} ${p.name}, tap when you're ready. Show my hand`;
async function shot(page, name) {
  if (SHOTS) await page.waitForTimeout(2500), await page.screenshot({ path: `${SHOTS}/${name.replace(/\W+/g, "-")}.png` });
}
// The seat with the device taps, once the double tap's time is over.
async function show(page) {
  await still(page);
  await button(page, "Show my hand").click();
  await cover(page).waitFor({ state: "detached", timeout: STEP_MS });
}

const size = async (v) => {
  const at = `${v.width}x${v.height}${v.text ? ` at ${v.text}% text` : ""}`;
  const page = await open(v);
  const next = after(MAIN);
  await start(page, MAIN, MAIN.current);
  await button(page, "End turn").waitFor({ timeout: STEP_MS });
  check(`${at}: the seat on turn has its hand, and no cover`, (await look(page)).hand === `hand ${MAIN.current}` && !(await cover(page).count()));
  await shot(page, `${at} 1 turn`);
  await forgetOnPress(page);
  // The second tap of a double tap, wherever the button is: it lands the moment the cover comes.
  await page.evaluate(() => {
    const watch = new MutationObserver(() => {
      const b = document.querySelector('[data-testid="pass-cover"] button');
      if (!b) return;
      watch.disconnect();
      window.__second = true;
      b.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });
    watch.observe(document, { childList: true, subtree: true });
  });
  await button(page, "End turn").click();
  await cover(page).waitFor({ timeout: STEP_MS });
  const quick = await page.evaluate(() => window.__second);
  await still(page);
  check(`${at}: the second tap of a double tap opens nothing`, quick === true && (await cover(page).count()) === 1, quick);
  const on = await look(page);
  await shot(page, `${at} 2 cover`);
  check(`${at}: End turn brings the cover for the next seat, and one button`, on.says === wording(next) && on.buttons.join() === "Show my hand", on);
  check(`${at}: no hand is drawn before the tap`, on.hand === "" && (await hands(page)).length === 0, [on.hand, await hands(page)]);
  check(`${at}: no other word of the tray can be read under the cover`, on.past.length === 0, on.past);
  check(`${at}: all of the cover fits in the tray, and the tray on the screen`, !on.clipped && on.parts.length === 3 && on.parts.every((p) => inside(p, on.tray)) && inside(on.tray, [0, 0, ...on.view]), on);
  check(`${at}: the button is at least 44 px tall`, on.parts[2]?.[3] - on.parts[2]?.[1] >= 44, on.parts[2]);
  await show(page);
  await still(page);
  const off = await look(page);
  await shot(page, `${at} 3 shown`);
  check(`${at}: the tap shows that seat's hand, and no other`, off.hand === `hand ${next.id}` && (await hands(page)).join() === `hand ${next.id}` && off.buttons.includes("Roll"), [off.hand, await hands(page), off.buttons]);
  check(`${at}: after the tap the tray has its words again`, off.past.length > 5, off.past);
  check(`${at}: the tray has the same place and size under the cover`, off.tray.join() === on.tray.join(), [on.tray, off.tray]);
  await page.context().close();
};

// What a seat's card and menu tell of what only that seat may know.
async function facts(page, id) {
  const card = page.locator(`[data-menu-trigger="${id}"]`);
  await card.click();
  const menu = await page.getByTestId("player-menu").innerText();
  await page.keyboard.press("Escape");
  await page.getByTestId("player-menu").waitFor({ state: "detached", timeout: STEP_MS });
  const line = await card.textContent();
  return { fortunes: /Your fortunes/.test(menu), total: /Your total/.test(menu), points: /plus \d hidden|\+\d/.test(line), you: /· you/.test(line) };
}

// #3428: the five counts Costs shows upright, "" when it shows none.
async function costs(page) {
  await button(page, "Table menu").click();
  await page.getByTestId("table-menu").getByRole("button", { name: /^Costs/ }).click();
  const card = page.getByTestId("cost-card");
  await card.waitFor({ timeout: STEP_MS });
  const counts = (await card.locator("[data-good] b").allTextContents()).join(" ");
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "detached", timeout: STEP_MS });
  return counts;
}

const others = async (v) => {
  const at = `a 7 at ${v.width}x${v.height}`;
  const page = await open(v);
  const [first] = owing(SEVEN);
  await start(page, SEVEN, SEVEN.current);
  await cover(page).waitFor({ timeout: STEP_MS });
  const told = (f) => Object.keys(f).filter((k) => f[k]).join();
  check(`${at}: under the cover no seat's card or menu tells what is private`, !told(await facts(page, SEVEN.current)) && !told(await facts(page, first)));
  const hid = v.desk ? "" : await costs(page);
  if (!v.desk) check(`${at}: under the cover Costs shows no seat's goods`, hid === "", hid);
  await show(page);
  await page.getByTestId("discard-pick").waitFor({ timeout: STEP_MS });
  const goods = v.desk ? "" : await costs(page);
  if (!v.desk) check(`${at}: after the tap Costs shows the goods of the seat that discards, not the roller's`, goods === RESOURCES.map((r) => seat(SEVEN, first).resources[r]).join(" "), goods);
  const roller = await facts(page, SEVEN.current);
  check(`${at}: while another seat discards, the roller's card and menu tell nothing private`, !told(roller), roller);
  const own = await facts(page, first);
  // Only the wide screen's cards have room for "· you".
  check(`${at}: the seat that discards has its own`, own.fortunes && own.total && own.points && own.you === !!v.desk, own);
  const fortunes = await page.getByTestId("fortunes-button").allTextContents();
  check(`${at}: the Fortune button counts the discarding seat's, not the roller's`, fortunes.join() === "Fortune · 2", fortunes);
  await shot(page, `${at} another seat discards`);
  await page.context().close();
};

const seven = async () => {
  const page = await open({ width: 1280, height: 720, desk: true });
  const [first, second] = owing(SEVEN);
  await start(page, SEVEN, SEVEN.current);
  await cover(page).waitFor({ timeout: STEP_MS });
  await forget(page);
  let g = SEVEN;
  for (const id of [first, second]) {
    const on = await look(page);
    check(`a 7: ${seat(g, id).name}'s discard waits under its own cover`, on.says === wording(seat(g, id)) && on.hand === "" && (await hands(page)).length === 0, [on, await hands(page)]);
    await show(page);
    check(`a 7: the tap brings ${seat(g, id).name}'s discard, not the roller's hand`, (await look(page)).hand === "discard", (await look(page)).hand);
    // By the page's own rules: this seat pays, and the device moves on.
    const action = chooseBotAction(g, id);
    await page.evaluate(([a, id]) => (window.__hands.clear(), window.__emberisle.getState().dispatch(a, id)), [action, id]);
    g = applyAction(g, id, action).state;
    if (holder(g) === id) return check("a 7: the discard moves on", false);
    await page.waitForFunction((t) => document.querySelector('[data-testid="pass-cover"]')?.getAttribute("aria-label") === t, `Pass to ${seat(g, holder(g)).name}`, { timeout: STEP_MS }).catch(() => {});
    if (id === first && owing(g).length > 1) return check("a 7: two seats owe", false);
  }
  const back = await look(page);
  check("a 7: the roller gets the device back under a cover, with no place lit for the wayfarer", g.phase === "robber" && back.says === wording(seat(g, g.current)) && back.lit === 0 && back.hand === "" && (await hands(page)).length === 0, back);
  check("a 7: nothing to place by the keyboard either", !(await page.getByRole("button", { name: /Forest|Hills|Pasture|Fields|Mountains/ }).count()));
  await show(page);
  check("a 7: the tap lights the wayfarer's places", (await look(page)).lit > 0 && (await look(page)).hand === `hand ${g.current}`);

  await put(page, OWN, OWN.current);
  await page.getByTestId("discard-pick").waitFor({ timeout: STEP_MS });
  check("a roller's own discard has no cover", !(await cover(page).count()));

  // The seat's own card and menu, before and after its tap.
  const next = after(MAIN);
  await put(page, MAIN, MAIN.current);
  await button(page, "End turn").click();
  await cover(page).waitFor({ timeout: STEP_MS });
  const under = await facts(page, next.id);
  check("under the cover the seat's menu and card tell no more than another seat's", !under.fortunes && !under.points, under);
  await show(page);
  const own = await facts(page, next.id);
  check("after the tap they show its own fortunes and hidden points", own.fortunes && own.points, own);
  await page.context().close();
};

const reload = async () => {
  for (const [name, g] of Object.entries({ "a main turn": MAIN, "another seat's discard": SEVEN })) {
    const page = await open();
    await start(page, g, holder(g));
    await page.waitForFunction((s) => localStorage.getItem("emberisle-practice-save")?.includes(`"seq":${s}`), g.seq, { timeout: STEP_MS }).catch(() => {});
    const back = async (how, at) => {
      await inPlay(at);
      await cover(at).waitFor({ timeout: STEP_MS });
      const on = await look(at);
      check(`${how} in ${name}: the cover for the seat that had the device, and no hand`, on.says === wording(seat(g, holder(g))) && on.hand === "" && (await hands(at)).length === 0, [on, await hands(at)]);
      await shot(at, `${how} in ${name}`);
      await show(at);
      const want = g.phase === "discard" ? "discard" : `hand ${g.current}`;
      check(`${how} in ${name}: the tap shows that hand, and no other was drawn`, (await look(at)).hand === want && (await hands(at)).join() === want, await hands(at));
    };
    await page.reload();
    await back("reload", page);
    const later = await page.context().newPage();
    await later.goto(URL_);
    await button(later, "Continue game").click({ timeout: STEP_MS });
    await back("Continue game", later);
    await page.context().close();
  }
};

const none = async () => {
  const page = await open();
  await start(page);
  // The roll-off and all eight opening placements, by the rules. Every state is drawn.
  let covers = 0;
  let steps = 0;
  for (; steps < 60; steps++) {
    const g = await page.evaluate(() => window.__emberisle.getState().state);
    if (g.phase === "roll") break;
    covers += await cover(page).count();
    const action = chooseBotAction(g, g.current);
    await page.evaluate((a) => new Promise((r) => (window.__emberisle.getState().dispatch(a), requestAnimationFrame(() => r()))), action);
  }
  check("the roll-off and the opening have no cover, nor has the first turn of the seat that placed last", steps > 16 && steps < 60 && covers === 0 && !(await cover(page).count()), { steps, covers });

  const rich = structuredClone(MAIN);
  Object.assign(seat(rich, rich.current).resources, { timber: 5, wool: 2, grain: 2, ore: 2 });
  await put(page, rich, rich.current);
  for (const action of [{ type: "bankTrade", give: "timber", want: "clay" }, { type: "buyCard" }]) {
    const done = await page.evaluate((a) => new Promise((r) => {
      const { ok, error } = window.__emberisle.getState().dispatch(a);
      requestAnimationFrame(() => r(ok || error));
    }), action);
    check(`no cover after a ${action.type} in the same turn`, done === true && !(await cover(page).count()) && (await look(page)).hand === `hand ${rich.current}`, done);
  }

  const over = structuredClone(MAIN);
  Object.assign(over, { phase: "over", winner: over.current });
  await put(page, over, after(MAIN).id);
  await page.getByRole("dialog").first().waitFor({ timeout: STEP_MS });
  check("a finished game has no cover", !(await cover(page).count()));
  await page.evaluate(() => window.__emberisle.getState().goTitle());

  await start(page, null, null, "Play with bots");
  await page.evaluate((g) => window.__emberisle.setState({ state: { ...g, players: g.players.map((p) => ({ ...p, kind: p.id === "p0" ? "human" : "bot" })) } }), { ...MAIN, current: "p0", phase: "roll" });
  await button(page, "Roll").waitFor({ timeout: STEP_MS });
  check("a practice game has no cover", !(await cover(page).count()) && (await look(page)).hand === "hand p0");
  await page.context().close();
};

// A real table on the host, with a turn on it that has a cover in pass and play.
const online = async () => {
  const page = await open();
  await page.getByRole("button", { name: "Host a table" }).click({ timeout: STEP_MS });
  const game = (f, arg) => page.evaluate(f, arg);
  await page.waitForFunction(() => window.__emberisle.getState().screen === "lobby" && window.__emberisle.getState().seats.length, null, { timeout: STEP_MS });
  // Three seats make a table.
  for (const n of [2, 3]) {
    await game(() => window.__emberisle.getState().addBot());
    await page.waitForFunction((n) => window.__emberisle.getState().seats.length === n, n, { timeout: STEP_MS });
  }
  await game(() => window.__emberisle.getState().setReady(true));
  await page.waitForFunction(() => window.__emberisle.getState().seats.every((s) => s.bot || s.ready), null, { timeout: STEP_MS });
  await game(() => window.__emberisle.getState().startTable());
  await inPlay(page);
  for (const whose of ["its own", "another seat's"]) {
    const on = await game(([g, own]) => new Promise((r) => {
      const { localId } = window.__emberisle.getState();
      const other = g.players.find((p) => p.id !== localId).id;
      window.__emberisle.setState({ state: { ...g, current: own ? localId : other, phase: "roll" }, seen: own ? other : localId });
      requestAnimationFrame(() => {
        const { mode, state } = window.__emberisle.getState();
        r({ mode, phase: state.phase, hand: window.__hand() === `hand ${localId}`, cover: !!document.querySelector('[data-testid="pass-cover"], [data-covered]') });
      });
    }), [MAIN, whose === "its own"]);
    check(`an online table has no cover on ${whose} turn`, on.mode === "online" && on.phase === "roll" && on.hand && !on.cover, on);
  }
  await page.context().close();
};

try {
  // Every job has a browser context of its own, so four run at a time.
  const jobs = [reload, seven, () => others(VIEWS[0]), () => others(VIEWS[8]), none, online, ...VIEWS.map((v) => () => size(v))];
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let job; (job = jobs.shift()); ) await job().catch((e) => check(String(e.message).split("\n")[0], false));
  }));
  check("no page errors", errors.length === 0, errors);
} finally {
  await browser.close();
}
console.log(failed ? `pass-cover prove: ${failed} FAILED` : "pass-cover prove ok");
process.exit(failed ? 1 : 0);
