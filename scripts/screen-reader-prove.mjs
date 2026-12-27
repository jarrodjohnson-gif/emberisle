// #3116: axe-core, the standard accessibility checker, on every main screen of the game, at a phone size and a desktop size.
// Screens: the title, the waiting room, the table in each phase, chat, stickers, the mute list, the Table menu and its sheets,
// the trade sheet, a trade question, a counter-offer, a robbery, a discard, the build list, the fortunes, a seat menu, the
// profile sheet and the win screen.
// It fails on any serious or critical fault, and on a second page banner, which axe calls moderate.
// axe reads the page as drawn, so it does not see text whose background is the 3D board: contrast-prove measures that.
// KNOWN lists what is let through, each with its reason. A line there that no screen needs any more fails too.
// No host runs: the online table is faked in the store. Zero page errors.
// Run: npm run screen-reader-prove
import assert from "node:assert/strict";
import axe from "axe-core";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";

const SIZES = [
  { tag: "390x844", width: 390, height: 844, touch: true },
  { tag: "1280x720", width: 1280, height: 720 },
];
const ALSO = new Set(["landmark-no-duplicate-banner"]);
// Let through: `rule` on an element that matches `css`. With `word`, only while the element's name still holds the word drawn on
// it ("Wood" on the card that shows "3 Wood"), which is what a person who speaks to the page says.
const KNOWN = [
  { rule: "label-content-name-mismatch", css: ".goods-card", word: true, reason: "draws the count and then the good; the name says the same as \"Wood: 3\"" },
  { rule: "label-content-name-mismatch", css: '[data-testid="fortunes-button"]', word: true, reason: "draws \"Fortune · 4\"; the name says \"Fortunes, 4 held\"" },
  { rule: "label-content-name-mismatch", css: '[data-testid="build-list"] [data-build]', word: true, reason: "the name is the piece; the line under it is in the description" },
  { rule: "label-content-name-mismatch", css: ".take-row button", word: true, reason: "draws \"Tide 12\"; the name says \"Tide, 12 cards\"" },
  { rule: "label-content-name-mismatch", css: ".trade-add", reason: "draws counts only, which its description says" },
];
const LIST = process.argv.includes("--list"); // print every fault, moderate ones too

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const faults = [];
const errors = [];
const used = new Set();
const listed = new Set();

// The table every in-game screen starts from: three people and a bot, online, with goods, fortunes and a few pieces.
const table = async () => {
  const { createGame } = await import("/src/lib/game/board.ts");
  const names = ["Ember", "Tide", "Pine"];
  const st = createGame({ seed: 20261227, humans: names.map((name) => ({ name })), bots: 1 });
  const land = st.vertices.filter((v) => v.hexes.length >= 2);
  st.players.forEach((p, i) => {
    p.resources = { timber: 3, clay: 2, wool: 3, grain: 2, ore: 2 };
    p.hidden = { knight: 1, road: 1, plenty: 1, monopoly: 1, vp: 0 };
    for (let k = 0; k < 2; k++) {
      const v = land[Math.floor(((i * 2 + k) * land.length) / 8)];
      v.building = { playerId: p.id, kind: k ? "stronghold" : "outpost" };
      const e = st.edges.find((x) => (x.va === v.id || x.vb === v.id) && !x.path);
      if (e) e.path = p.id;
    }
  });
  Object.assign(st, { phase: "main", rollOff: null, current: "p0", dice: [3, 5], turn: 5, seq: 20 });
  const seats = st.players.map((p, i) => ({ id: `s${i}`, pid: p.id, name: p.name, color: p.color, ready: true, connected: true, bot: p.kind === "bot" }));
  const line = (i, text) => ({ id: i + 1, seat: seats[i].id, player: seats[i].pid, name: seats[i].name, color: seats[i].color, text, at: Date.now() - 5000 + i * 1000 });
  window.__table = st;
  window.__emberisle.setState({
    screen: "play", mode: "online", code: "K7QP", seatId: "s0", localId: "p0", spectator: false, isHost: true, state: st, seats,
    net: { say() {}, act: () => true, close() {}, ttt() {}, answerTurnExtension() {} },
    legal: { outpost: [], path: [], stronghold: [], wayfarer: [] }, banner: null, error: null, unread: 0, chatDraft: "",
    chat: [line(0, "hi all"), line(1, "good luck @Ember"), { ...line(2, "🔊 Airhorn"), sound: "sb_airhorn" }],
    gameLog: ["Game started.", "Tide rolled 8!", "Ember rolled 6!", "Ember laid a path."].map((text, i) => ({ at: Date.now() - 9000 + i * 500, text })),
  });
};

async function run(v) {
  const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: !!v.touch, isMobile: !!v.touch, reducedMotion: "reduce" });
  await ctx.addInitScript(axe.source);
  const page = await ctx.newPage();
  // No host runs here, so the title's check of the default host is refused; drop only that socket's error.
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("WebSocket connection to 'ws://127.0.0.1:8787/' failed") && errors.push(`${v.tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${v.tag}: ${e}`));
  let screens = 0;
  const audit = async (screen) => {
    // A sheet that is still fading in has pale text; wait for every animation that ends by itself (not one tied to scrolling).
    await page.waitForFunction(() => document.getAnimations().every((a) => a.timeline !== document.timeline || a.playState !== "running" || a.effect.getComputedTiming().iterations === Infinity));
    const got = await page.evaluate(async (known) => {
      // The page sets some marks as it draws a frame: a ResizeObserver makes the Your numbers strip a Tab stop. So let it draw first.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const r = await window.axe.run(document, { resultTypes: ["violations"], rules: { "label-content-name-mismatch": { enabled: true } } });
      const letThrough = (rule, el) => known.findIndex((k) => {
        if (k.rule !== rule || !el?.matches(k.css)) return false;
        const name = (el.getAttribute("aria-label") ?? "").toLowerCase();
        const words = el.innerText.toLowerCase().split(/[\n·\d]/).map((w) => w.trim()).filter((w) => /[a-z]/.test(w));
        return !k.word || (words.length > 0 && name.includes(words[0]));
      });
      return {
        passes: r.passes.length,
        faults: r.violations.flatMap((x) => x.nodes.map((n) => ({ rule: x.id, impact: n.impact ?? x.impact, target: n.target.join(" "), html: n.html.slice(0, 160), known: letThrough(x.id, document.querySelector(n.target[0])) }))),
      };
    }, KNOWN);
    assert.ok(got.passes > 10, `${v.tag} ${screen}: axe ran (${got.passes} rules passed)`);
    screens++;
    for (const f of got.faults) {
      if (LIST && f.rule !== "region" && !listed.has(f.rule + f.target)) console.log(`${v.tag} ${screen}: ${f.impact} ${f.rule} ${f.target}\n    ${f.html}`);
      listed.add(f.rule + f.target);
      if (!["serious", "critical"].includes(f.impact) && !ALSO.has(f.rule)) continue;
      if (f.known >= 0) used.add(KNOWN[f.known]);
      else faults.push(`${v.tag} ${screen}: ${f.impact} ${f.rule} ${f.target}\n    ${f.html}`);
    }
  };
  const press = (loc) => (v.touch ? loc.tap() : loc.click());
  const shown = (id) => page.getByTestId(id).first().waitFor();
  const escape = async (id) => {
    await page.keyboard.press("Escape");
    await page.getByTestId(id).waitFor({ state: "detached" });
  };
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  // The table again, with `change` made to its game.
  const phase = async (name, change) => {
    await page.evaluate(([change]) => {
      const st = structuredClone(window.__table);
      Object.assign(st, change, { seq: window.__emberisle.getState().state.seq + 1 });
      window.__emberisle.setState({ state: st, offer: null, banner: null, buildMode: "none" });
    }, [change]);
    await page.waitForFunction((p) => window.__emberisle.getState().state.phase === p, change.phase);
    await audit(`table, ${name}`);
  };

  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().setName("Ember"));
  await button("Host a table").waitFor();
  await audit("title");
  await press(page.locator("details.seat-settings > summary"));
  await press(page.locator('[data-testid="wayfarer-setup"] > summary'));
  await audit("title, sections open");
  await press(button("Profile"));
  await shown("profile-sheet");
  await audit("profile sheet");
  await escape("profile-sheet");

  await page.evaluate(() => {
    const seat = (i, name, color, more) => ({ id: `s${i}`, pid: null, name, color, ready: true, connected: true, host: i === 0, bot: false, ...more });
    window.__emberisle.setState({
      screen: "lobby", mode: "online", code: "K7QP", seatId: "s0", isHost: true, spectator: false, state: null,
      net: { say() {}, act: () => true, close() {}, ttt() {} },
      seats: [seat(0, "Ember", "#d64933", { ready: false }), seat(1, "Tide", "#2b6cb0"), seat(2, "Bot 2", "#2f855a", { bot: true })],
      chat: [{ id: 1, seat: "s1", player: "p1", name: "Tide", color: "#2b6cb0", text: "ready when you are", at: Date.now() }],
    });
  });
  await shown("lobby-card");
  await shown("chat-log");
  await audit("waiting room");
  await press(page.getByRole("tab", { name: "Play games" }));
  await audit("waiting room, Play games");

  await page.evaluate(table);
  await page.locator('button[aria-controls="table-menu"]').waitFor();
  await page.waitForFunction(() => window.__isle?.renders > 0);
  await phase("roll-off", { phase: "rollOff", rollOff: { rolls: {}, contenders: ["p0", "p1", "p2", "p3"] } });
  await phase("first outpost", { phase: "setupSettle", turn: 0 });
  await phase("first path", { phase: "setupRoad", turn: 0 });
  await phase("roll", { phase: "roll" });
  await phase("another player's turn", { phase: "roll", current: "p1" });
  await phase("wayfarer", { phase: "robber" });
  await page.evaluate(() => window.__emberisle.setState({ pendingSteal: { kind: "moveRobber", hexId: window.__table.hexes[0].id, targets: ["p1", "p2"] } }));
  await page.getByText("Take from whom?").first().waitFor();
  await audit("robbery");
  await page.evaluate(() => window.__emberisle.setState({ pendingSteal: null }));
  await phase("discard", { phase: "discard", discardNeeded: { p0: 6 } });
  await phase("main", { phase: "main" });

  await press(button("Trade"));
  await shown("trade-panel");
  await audit("trade sheet");
  await escape("trade-panel");
  await press(page.getByTestId("fortunes-button"));
  await shown("fortune-tray");
  await audit("fortunes");
  await escape("fortune-tray");
  await press(page.getByTestId("build-open"));
  await shown("build-list");
  await audit("build list");
  await escape("build-list");

  await press(page.locator('[data-menu-trigger="p1"]:visible').first());
  await page.locator("#player-menu-p1").waitFor();
  await audit("seat menu");
  await page.keyboard.press("Escape");

  const menu = page.getByTestId("table-menu");
  const trigger = page.locator('button[aria-controls="table-menu"]');
  await press(trigger);
  await menu.waitFor();
  await audit("Table menu");
  await press(page.getByTestId("sound-entry"));
  await shown("sound-sheet");
  await audit("sound sheet");
  await press(page.getByTestId("sound-back"));
  await press(menu.getByRole("button", { name: /^Leave/ }));
  await shown("leave-confirm");
  await audit("leave question");
  await press(button("Stay"));
  await press(page.getByTestId("log-entry"));
  await shown("game-log");
  await audit("game log");
  await escape("game-log");
  for (const [name, id] of [["Costs", "cost-card"], ["How to play", null]]) {
    if (!(await menu.isVisible())) await press(trigger);
    await press(menu.getByRole("button", { name, exact: true }));
    const sheet = id ? page.getByTestId(id) : page.getByRole("dialog", { name });
    await sheet.waitFor();
    await audit(name);
    await page.keyboard.press("Escape");
    await sheet.waitFor({ state: "detached" });
  }

  await phase("a trade question", { phase: "main", current: "p1" });
  await page.evaluate(() => window.__emberisle.setState({ offer: { tradeId: "t1", from: "p1", fromName: "Tide", give: { wool: 2 }, want: { ore: 1 }, until: null, counter: true }, declined: [] }));
  await shown("trade-toast");
  await audit("trade question");
  await press(page.getByTestId("trade-counter"));
  await shown("counter-panel");
  await audit("counter-offer");
  await escape("counter-panel");
  await phase("main again", { phase: "main" });

  await press(page.getByRole("button", { name: /^Open chat/ }));
  await shown("chat-log");
  await audit("chat");
  await press(button("Mute players"));
  await shown("chat-mute-panel");
  await audit("mute list");
  await press(page.locator('[data-testid^="chat-mute-seat-"]').first());
  await audit("mute list, one muted");
  await press(button("Mute players"));
  await press(page.locator("#chat-tab-sounds"));
  await page.locator('#chat-tabpanel button').first().waitFor();
  await audit("sounds and stickers");
  await press(button("Close chat"));

  await phase("win screen", { phase: "over", winner: "p0" });
  await shown("win-screen");
  await audit("win screen");
  await ctx.close();
  console.log(`${v.tag}: ${screens} screens checked`);
}

let code = 0;
const started = Date.now();
try {
  for (const v of SIZES) await run(v);
  assert.deepEqual(faults, [], `${faults.length} faults\n${faults.join("\n")}`);
  for (const k of KNOWN) assert.ok(used.has(k), `the exception for ${k.rule} on ${k.css} is not needed any more`);
  assert.deepEqual(errors, [], "zero console and page errors");
  console.log(`screen-reader-prove ok, ${Math.round((Date.now() - started) / 1000)} s`);
} catch (e) {
  console.error(e.message);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
