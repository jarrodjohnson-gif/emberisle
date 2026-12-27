// #2041, #2061 and #2202: the tray's last-event line stays inside the tray when a build is armed. At 320x568 and 390x844 (touch),
// and at the device sizes with safe-area insets (375x667, 430x932, 440x956, 626x890, 466x678, 568x320, 667x375, 844x390, 852x393, 890x626, 678x466),
// with Outpost and then Upgrade armed on my main turn, the line lies within the tray's edges. At 390x844 (#2061) it also
// stays one line (an ellipsis, not a wrap); at 320x568 and at 667x375 with 200% text (#2920) it stays inside too; at 320x568 (#2041) it may drop to its own line, so the height check is for
// 390 only. #2868: the sideways column keeps two lines for the event where that adds no scroll: a long-name wayfarer
// line is whole at 667x375 and 956x440, no line takes more than two, the card, hand and End turn are where they are for a
// short line, and the hand stays put from your turn to Roll (at 100% also on a bot's turn). With 150% text on 956x440 and
// 678x466, and 200% on 568x320, there is no spare line and it stays one line. Every failure is listed before the run fails. SHOT_DIR=<dir> also writes a picture per size and mode at device scale 2.
// #2935: at 768x1024 and 200% text, on another player's turn, the line stays inside the tray.
// Run: npm run tray-event-prove
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const SHOT_DIR = process.env.SHOT_DIR;
const VIEWS = [
  { width: 320, height: 568 },
  // #2920: at 200% text the line's 9 rem floor is wider than this tray; the main phase with nothing armed is checked too.
  { width: 320, height: 568, scale: 2, modes: ["none", "outpost", "stronghold"] },
  { width: 390, height: 844, oneLine: true },
  { width: 375, height: 667, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 430, height: 932, insets: { top: 59, right: 0, bottom: 34, left: 0 } },
  { width: 440, height: 956, insets: { top: 62, right: 0, bottom: 34, left: 0 } },
  { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 568, height: 320, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  { width: 844, height: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  { width: 852, height: 393, insets: { top: 0, right: 59, bottom: 21, left: 59 } },
  { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  // #2920: the sideways column is narrower than 9 rem at 200% text too.
  { width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 }, scale: 2, modes: ["none"] },
  // #2935: an upright tablet at 200% text on another player's turn: a 16-wide-letter name leaves the line less than 9 rem.
  { width: 768, height: 1024, scale: 2, modes: ["none"], rival: "WWWWWWWWWWWWWWWW" },
];
const MODES = ["outpost", "stronghold"];

function game(rival) {
  let g = createGame({ humans: [{ name: "Ember" }], bots: 3, seed: 11 });
  while (g.phase !== "roll") g = applyAction(g, g.current, chooseBotAction(g, g.current)).state;
  g.phase = "main";
  g.current = "p0";
  g.dice = [3, 4];
  g.players.find((p) => p.id === "p0").resources = { timber: 5, clay: 5, wool: 5, grain: 5, ore: 5 };
  if (rival) {
    g.current = "p1";
    g.players.find((p) => p.id === "p1").name = rival;
  }
  return g;
}

if (SHOT_DIR) mkdirSync(SHOT_DIR, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const PORT = vite.httpServer.address().port;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const failures = [];
try {
  for (const v of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOT_DIR ? 2 : 1 });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    const page = await ctx.newPage();
    if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
    page.on("pageerror", (e) => failures.push(`${v.width}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
    if (v.scale) await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, v.scale);
    for (const mode of v.modes ?? MODES) {
      await page.evaluate((g) => {
        const e = window.__emberisle;
        if (e.getState().screen !== "play") e.getState().startAi();
        e.setState({ runBots: () => {}, state: g, buildMode: "none", pendingPlace: null, error: null, banner: null, toast: null });
      }, game(v.rival));
      await page.getByTestId(v.rival ? "turn-banner" : "build-open").waitFor();
      await page.evaluate((mode) => window.__emberisle.setState({ buildMode: mode }), mode);
      if (mode !== "none") await page.getByTestId("build-cancel").waitFor();
      await page.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r)); });
      const m = await page.evaluate(() => {
        const ev = document.querySelector('[data-testid="log-line"]');
        const r = ev.getBoundingClientRect();
        const t = document.querySelector("[data-hud-stack]").getBoundingClientRect();
        return {
          text: ev.textContent.trim(),
          status: document.querySelector('[data-testid="turn-banner"]')?.textContent.trim(),
          hidden: ev.hidden,
          cut: ev.scrollWidth > ev.clientWidth + 1,
          evRight: r.right,
          trayRight: t.right,
          evLeft: r.left,
          trayLeft: t.left,
          evTop: r.top,
          evBottom: r.bottom,
        };
      });
      const at = `${v.width}x${v.height}${v.scale ? `@${v.scale * 100}%` : ""} ${mode}`;
      console.log(`${at}: event "${m.text}" ${m.evLeft.toFixed(1)}..${m.evRight.toFixed(1)} (${(m.evBottom - m.evTop).toFixed(1)} px), tray ${m.trayLeft.toFixed(1)}..${m.trayRight.toFixed(1)}, cut ${m.cut}`);
      if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${v.width}x${v.height}${v.scale ? `-${v.scale * 100}` : ""}-${mode}.png` });
      if (!m.text || m.hidden) failures.push(`${at}: no last-event line shown`);
      if (v.rival && !m.status?.startsWith(`Wait for ${v.rival}`)) failures.push(`${at}: not on the other player's turn (status "${m.status}")`);
      if (m.evRight > m.trayRight + 0.5 || m.evLeft < m.trayLeft - 0.5) failures.push(`${at}: the last-event line (${m.evLeft.toFixed(1)}..${m.evRight.toFixed(1)}) leaves the tray (${m.trayLeft.toFixed(1)}..${m.trayRight.toFixed(1)})`);
      if (v.oneLine && m.evBottom - m.evTop > 28) failures.push(`${at}: the last-event line wraps (${(m.evBottom - m.evTop).toFixed(1)} px tall)`);
    }
    await ctx.close();
  }
  // #2868: the sideways column. The same long names each time: a short line first, then the wayfarer lines.
  const SHORT = "Pine buys a fortune.";
  const NO_STEAL = "Bartholomew moves the wayfarer — no goods change hands.";
  const STEAL = "Bartholomew moves the wayfarer — Bartholomew gains 1 good; Maximiliana loses 1 good; Maximiliana is the public leader.";
  for (const c of [
    { width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 }, whole: [NO_STEAL], lines: 2 },
    { width: 956, height: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 }, whole: [NO_STEAL], lines: 2 },
    { width: 956, height: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 }, scale: 1.5, whole: [], lines: 1 },
    { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 }, scale: 1.5, whole: [], lines: 1 },
    { width: 568, height: 320, insets: { top: 0, right: 0, bottom: 0, left: 0 }, scale: 2, whole: [], lines: 1 },
  ]) {
    const at = `${c.width}x${c.height}${c.scale ? `@${c.scale * 100}%` : ""} wayfarer`;
    const ctx = await browser.newContext({ viewport: { width: c.width, height: c.height }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOT_DIR ? 2 : 1 });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    const page = await ctx.newPage();
    await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: c.insets });
    page.on("pageerror", (e) => failures.push(`${at}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle && window.__isle?.renders > 0);
    if (c.scale) await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, c.scale);
    const show = async (text, turn = {}) => {
      await page.evaluate(({ g, text }) => {
        const e = window.__emberisle;
        if (e.getState().screen !== "play") e.getState().startAi();
        e.setState({ runBots: () => {}, state: g, buildMode: "none", pendingPlace: null, error: null, banner: null, toast: null, gameLog: [{ id: text.length, text }] });
      }, { g: Object.assign(game(), turn), text });
      await page.getByTestId(turn.current || turn.phase ? "turn-banner" : "build-open").waitFor();
      await page.waitForFunction((text) => document.querySelector('[data-testid="log-line"]').textContent === text, text);
      await page.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise((r) => requestAnimationFrame(r)); });
      return page.evaluate(() => {
        const ev = document.querySelector('[data-testid="log-line"]');
        const top = (q) => document.querySelector(q).getBoundingClientRect().top;
        return {
          whole: ev.scrollWidth <= ev.clientWidth && ev.scrollHeight <= ev.clientHeight + 1,
          lines: Math.round(ev.getBoundingClientRect().height / parseFloat(getComputedStyle(ev).lineHeight)),
          card: top("[data-hud-stack]"),
          hand: top('[data-testid="hand-dock"]'),
          end: document.querySelector(".hud-stack > .end-footer")?.getBoundingClientRect().top,
        };
      });
    };
    const short = await show(SHORT);
    // The hand stays put from your turn to your roll and, at 100% text, to a bot's build turn, whose title takes two lines
    // (with larger text that title moved the hand before #2868 too).
    for (const [name, turn] of [["your roll", { phase: "roll", dice: null }], ...(c.scale ? [] : [["a bot's turn", { current: "p1" }]])]) {
      const m = await show(SHORT, turn);
      console.log(`${at}: ${name}: hand ${short.hand} -> ${m.hand}`);
      if (Math.abs(m.hand - short.hand) > 0.5) failures.push(`${at}: the hand moved on ${name} (${short.hand} -> ${m.hand})`);
    }
    for (const text of [NO_STEAL, STEAL]) {
      const m = await show(text);
      console.log(`${at}: "${text}" ${m.lines} line(s), whole ${m.whole}, hand ${short.hand} -> ${m.hand}, End turn ${short.end} -> ${m.end}`);
      if (SHOT_DIR) await page.screenshot({ path: `${SHOT_DIR}/${c.width}x${c.height}-wayfarer-${text === STEAL ? "steal" : "plain"}.png` });
      if (c.whole.includes(text) && !m.whole) failures.push(`${at}: "${text}" is cut off`);
      if (m.lines > c.lines) failures.push(`${at}: "${text}" takes ${m.lines} lines, over ${c.lines}`);
      if (Math.abs(m.card - short.card) > 0.5) failures.push(`${at}: "${text}" moved the card's top (${short.card} -> ${m.card})`);
      if (Math.abs(m.hand - short.hand) > 0.5 || Math.abs(m.end - short.end) > 0.5) failures.push(`${at}: "${text}" moved the hand (${short.hand} -> ${m.hand}) or End turn (${short.end} -> ${m.end})`);
      // With no End turn row found, both tops are undefined and their difference is NaN, which is not over 0.5: the line
      // above then passes. Every size here is a sideways phone, where the column has that row.
      if (!Number.isFinite(short.end) || !Number.isFinite(m.end)) failures.push(`${at}: "${text}": no End turn row to measure (${short.end} -> ${m.end})`);
    }
    await ctx.close();
  }
} finally {
  await browser.close();
  await vite.close();
}
for (const f of failures) console.log(`FAIL ${f}`);
if (failures.length) process.exit(1);
console.log("tray-event-prove: the last-event line stays inside the tray at 320x568, 390x844 and the 11 device sizes with safe-area insets");
