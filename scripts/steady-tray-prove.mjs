// #3016: on an upright phone the turn tray keeps one height, and the hand keeps its place, from the first roll to the win
// (Jarrod's card, 2026-12-25, A "Buttons stay, greyed out"). At each size (two of them at 200% text too), in practice and online:
// - in every state below, with a short, a middling and a long newest event, the tray's top, bottom and height, and the hand's
//   top, are the same to 0.5 px, and the tray does not scroll;
// - with nothing to press the row shows Build, Trade and End turn greyed out, where the live ones are on my turn. They are not
//   buttons; a held Fortune in that row is, and opens the fortunes;
// - the online clock, "more time", its vote and the error line show whole on the screen, hold their words, and cover no button or the status line;
// - every button's middle belongs to it, and every one is at least 44 px both ways.
// - with the table extras on (#3030) all of it holds too, at the height that table's own line needs, a button in it or not.
// Each check runs on main's layout too: without `.hud-steady` it fails. Run: npm run steady-tray-prove
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { chromium } from "./proof-browser.mjs";

const VIEWS = [
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { width: 440, height: 956, insets: { top: 62, right: 0, bottom: 34, left: 0 } },
  { width: 375, height: 667, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 }, text: 32 },
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 }, text: 32 },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 }, extras: true },
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 }, extras: true },
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 }, text: 32, extras: true },
];
// phase, whose turn (me or a rival), and what is open. `held` holds a fortune, `idle` expects the greyed row.
const PLAY = {
  main: { phase: "main" },
  "main, a fortune": { phase: "main", held: true },
  roll: { phase: "roll" },
  "roll, a fortune": { phase: "roll", held: true },
  armed: { phase: "main", armed: true },
  "a spot picked": { phase: "main", armed: true, picked: true },
  "move the wayfarer": { phase: "robber", idle: true },
  "take from whom": { phase: "robber", steal: true },
  discard: { phase: "discard", owes: "p0" },
  "my 7, a rival discards": { phase: "discard", owes: "rival", idle: true },
  "a rival's 7, I discard": { phase: "discard", rival: true, owes: "p0" },
  "a rival's main": { phase: "main", rival: true, idle: true },
  "a rival's main, a fortune": { phase: "main", rival: true, held: true, idle: true },
  "a rival's roll": { phase: "roll", rival: true, idle: true },
  "a rival's wayfarer": { phase: "robber", rival: true, idle: true },
  "an offer to me": { phase: "main", rival: true, offer: "in" },
  "an offer I cannot pay": { phase: "main", rival: true, offer: "in", poor: true },
  "my offer": { phase: "main", offer: "out" },
  "an error": { phase: "main", error: true },
  "an error under a banner": { phase: "main", error: true, banner: true },
  "a banner, a rival's main": { phase: "main", rival: true, idle: true, banner: true },
  "nobody took it": { phase: "main", rival: true, idle: true, outcome: "Nobody took it." },
  "a long name took it": { phase: "main", rival: true, idle: true, outcome: "Bartholomew Wax takes it." },
  "an offer to me, a banner": { phase: "main", rival: true, offer: "in", banner: true },
  "discard, a banner": { phase: "discard", owes: "p0", banner: true },
};
const CLOCKED = ["main", "roll", "armed", "move the wayfarer", "take from whom", "discard", "a rival's main", "a rival's main, a fortune", "an offer to me", "my offer", "nobody took it", "an offer to me, a banner", "discard, a banner", "an error under a banner"];
const STATES = [
  ...Object.entries(PLAY).map(([name, s]) => ({ name, ...s })),
  ...CLOCKED.flatMap((name) => ["ask", "clock", "vote"].map((online) => ({ name: `online ${name}, ${online}`, ...PLAY[name], online }))),
  // The other rivals online have a long name; a short one leaves room for every word.
  ...["ask", "clock", "vote"].map((online) => ({ name: `online a short name's main, ${online}`, ...PLAY["a rival's main"], online, short: true })),
];
const EVENTS = ["Pine passed.", "Bot passed for Dune; Embery's turn.", "Pine moves the wayfarer — Pine gains 1 good; Embery loses 1 good."];

let base = createGame({ humans: [{ name: "Embery" }], bots: 3, seed: 11 });
while (base.phase !== "roll") base = applyAction(base, base.current, chooseBotAction(base, base.current)).state;

const vite = await createServer({ server: { host: "127.0.0.1", port: 0, hmr: false, watch: null }, logLevel: "silent" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
// The tray is HTML; no 3D keeps this quick.
const browser = await chromium.launch({ args: ["--disable-3d-apis"] });
const failures = [];
const check = (ok, msg) => ok || (failures.push(msg), console.log(`FAIL ${msg}`));

const load = (page, s, text, seq, extras) =>
  page.evaluate(([g, s, text, seq, extras]) => {
    const store = window.__emberisle;
    const me = g.players.find((p) => p.id === "p0");
    const rivals = g.players.filter((p) => p.id !== "p0");
    // Online a rival is a person, so "more time" can be asked.
    // The roll-off shuffles the seats and their names: every run reads the same ones. My seat and the rival on turn come first,
    // because at 320 px and 200% text the seat strip is wider than the screen and scrolls the page to a last seat on turn.
    g.players = [me, ...rivals];
    rivals[0].name = "Dune (bot)";
    rivals[1].name = "Tide (bot)";
    rivals[2].name = "Pine (bot)";
    if (s.online) rivals.forEach((p) => { p.kind = "human"; p.name = p.name.replace(" (bot)", ""); });
    if (s.online && !s.short) rivals[0].name = "Bartholomew Wax";
    g.current = s.rival ? rivals[0].id : "p0";
    g.phase = s.phase;
    g.seq = seq;
    // Two games in three hold a bottle, so its button comes and goes; Give shows on my turn.
    if (extras) g.extras = { on: ["volcano", "teams", "bottle"], heat: 4, dry: Object.fromEntries(g.players.map((p) => [p.id, 2])), bottles: seq % 3 ? { p0: 1 } : {}, teams: [["p0", rivals[1].id], [rivals[0].id, rivals[2].id]], target: 17 };
    g.dice = s.phase === "roll" ? null : [3, 4];
    me.resources = s.poor ? { timber: 0, clay: 0, wool: 1, grain: 0, ore: 0 } : { timber: 3, clay: 2, wool: 2, grain: 2, ore: 1 };
    if (s.held) me.hidden.plenty = 1;
    const owes = s.owes === "rival" ? rivals[1].id : s.owes;
    if (owes) g.discardNeeded = { [owes]: 4 };
    const target = owes ?? g.current;
    const from = s.offer === "out" ? me : rivals[0];
    const offer = s.offer ? { tradeId: `o${seq}`, from: from.id, fromName: from.name, give: s.offer === "out" ? { timber: 1 } : { ore: 1 }, want: s.offer === "out" ? { ore: 1 } : { timber: 1 }, until: null } : null;
    const now = Date.now();
    const voters = g.players.filter((p) => p.id !== target).map((p) => p.id);
    const extension = { target, key: "k", used: false, result: null, vote: s.online === "vote" ? { id: `v${seq}`, target, voters, yes: [], no: [], until: now + 20_000 } : null };
    const stub = { getTurnExtension: () => extension, subscribeTurnExtension: () => () => {} };
    const net = new Proxy(stub, { get: (o, k) => (k in o ? o[k] : k === "then" ? undefined : () => undefined) });
    const deadline = now + (s.online === "clock" ? 25_000 : 90_000);
    store.setState({
      runBots: () => {}, net: s.online ? net : null, mode: s.online ? "online" : "ai", localId: "p0", clockSkew: 0, connectionHealth: { status: "Reachable", rtt: 40 },
      turnTimer: s.online ? { player: target, deadline, at: deadline, host: now } : null,
      state: g, offer, declined: [], toast: null, tradeOutcome: s.outcome ?? null, tradeTaker: null,
      banner: s.banner ? "Pine moves the wayfarer and takes a card from Embery, who has seven left." : null, menuFor: null, error: s.error ? "That spot is taken. Pick another one." : null,
      buildMode: s.armed ? "outpost" : "none", pendingPlace: s.picked ? { kind: "outpost", id: g.vertices.find((v) => !v.building).id } : null,
      pendingSteal: s.steal ? { hexId: g.hexes[0].id, kind: "moveRobber", targets: rivals.map((p) => p.id) } : null,
      gameLog: [{ id: seq, text }],
    });
  }, [structuredClone(base), s, text, seq, extras]);

// What must be on screen before the state is read, so a lazy piece that is still loading is never measured.
const ready = (page, s) =>
  page.waitForFunction((s) => {
    const q = (x) => document.querySelector(x);
    if (s.steal && !q(".take-row")) return false;
    if (s.owes === "p0" && !q(".discard-pick")) return false;
    if (s.offer && !q(".trade-answers")) return false;
    if (!!s.banner !== !!q('[data-testid="banner"]')) return false;
    if (!!s.outcome !== !!q('[data-testid="trade-outcome"]')) return false;
    if (s.online === "clock" && !q('[data-testid="turn-countdown"]')) return false;
    if (s.online === "vote" && !q('[data-testid="turn-extension-vote"]')) return false;
    if (s.online === "ask" && !q('[data-testid="turn-extension-ask"]')) return false;
    if (!s.online && q('[data-testid^="turn-extension"], [data-testid="turn-countdown"]')) return false;
    if (!s.steal && q(".take-row")) return false;
    if (s.owes !== "p0" && q(".discard-pick")) return false;
    return !!s.offer === !!q(".trade-answers");
  }, s);

const read = (page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const round = (n) => Math.round(n * 10) / 10;
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), w: round(r.width), h: round(r.height) }; };
    const tray = document.querySelector("[data-hud-stack]");
    const shown = (el) => el && el.getBoundingClientRect().height > 1 && getComputedStyle(el).visibility !== "hidden";
    const hand = tray.querySelector('[data-testid="hand-dock"]');
    const root = tray.parentElement;
    const name = (b) => b.textContent.trim() || b.getAttribute("aria-label");
    const buttons = [...root.querySelectorAll("button")].filter(shown).map((b) => {
      const r = b.getBoundingClientRect();
      return { name: name(b), off: b.disabled, ...box(b), hit: b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) };
    });
    const status = tray.querySelector('[data-testid="turn-banner"]');
    return {
      tray: box(tray), over: [tray.scrollHeight - tray.clientHeight, tray.scrollWidth - tray.clientWidth], hand: shown(hand) ? box(hand).top : null, buttons,
      status: shown(status) ? { ...box(status), cut: status.scrollHeight > status.clientHeight + 1 || status.scrollWidth > status.clientWidth + 1 } : null,
      event: shown(tray.querySelector('[data-testid="log-line"]')) ? box(tray.querySelector('[data-testid="log-line"]')) : null,
      cut: [...tray.querySelectorAll(".take-row .truncate")].filter((el) => el.textContent.length <= 5 && el.scrollWidth > el.clientWidth).map((el) => el.textContent),
      outcome: shown(tray.querySelector('[data-testid="trade-outcome"]')) ? (() => { const el = tray.querySelector('[data-testid="trade-outcome"]'); return { ...box(el), cut: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1 }; })() : null,
      banner: shown(root.querySelector('[data-testid="banner"]')) ? box(root.querySelector('[data-testid="banner"]')) : null,
      grey: [...tray.querySelectorAll(".tray-idle > [aria-disabled]")].filter(shown).map((el) => ({ name: el.textContent, wide: el.scrollWidth > el.clientWidth + 1, ...box(el) })),
      question: (() => { const p = root.querySelector('[data-testid="turn-extension-vote"] > p'); return p && { ...box(p), cut: p.scrollWidth > p.clientWidth + 1 }; })(),
      extras: ['[data-testid="turn-countdown"]', '[data-testid="turn-extension-ask"]', '[data-testid="turn-extension-vote"]', ".tray-error"].map((q) => [q, root.querySelector(q)]).filter(([, el]) => shown(el)).map(([q, el]) => {
        const range = document.createRange();
        // Its last words: the time, or the button's label. The vote cuts its own line with an ellipsis.
        if (!el.matches("section")) range.selectNodeContents(el.lastChild);
        const words = [...range.getClientRects()].filter((r) => r.width > 1.5 && r.height > 1.5);
        const r = el.getBoundingClientRect();
        return { q, ...box(el), spill: words.some((w) => w.left < r.left - 1 || w.right > r.right + 1 || w.top < r.top - 1 || w.bottom > r.bottom + 1) };
      }),
    };
  });
const cross = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

async function run({ width, height, insets, text: px, extras }) {
  const tag = `${width}x${height}${px ? ` ${px} px text` : ""}${extras ? " with extras" : ""}`;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on("pageerror", (e) => check(false, `${tag}: page error ${e}`));
  await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  await page.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.evaluate(() => window.__emberisle.getState().startAi());
  await page.waitForSelector("[data-hud-stack]");
  if (px) await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, px);
  let seq = 1000;
  let want = null;
  let live = null;
  const heights = new Set();
  for (const s of STATES) {
    for (const text of EVENTS) {
      await load(page, s, text, ++seq, extras);
      await ready(page, s);
      if (extras) await page.getByTestId("extras-row").waitFor();
      const m = await read(page);
      const at = `${tag} ${s.name} (${text.length} letters)`;
      want ??= m;
      heights.add(m.tray.h);
      const near = (a, b) => Math.abs(a - b) <= 0.5;
      check(near(m.tray.top, want.tray.top) && near(m.tray.bottom, want.tray.bottom), `${at}: the tray is ${m.tray.h} px, ${m.tray.top}..${m.tray.bottom}; on my turn ${want.tray.h} px, ${want.tray.top}..${want.tray.bottom}`);
      if (s.owes !== "p0") check(m.hand !== null && near(m.hand, want.hand), `${at}: the hand is at ${m.hand}, on my turn at ${want.hand}`);
      check(m.over[0] <= 0 && m.over[1] <= 0, `${at}: the tray scrolls ${m.over}`);
      if (s.name === "main") live = m.buttons;
      for (const b of m.buttons) {
        check(b.w >= 43.9 && b.h >= 43.9, `${at}: ${b.name} is ${b.w}x${b.h}`);
        check(b.off || b.hit, `${at}: the middle of ${b.name} is covered`);
      }
      // The idle row: greyed out.
      if (s.idle) {
        check(m.grey.map((g) => g.name).join() === "Build,Trade,End turn", `${at}: the greyed row reads "${m.grey.map((g) => g.name)}"`);
        check(!m.grey.some((g) => g.wide), `${at}: a greyed label is wider than its box ${JSON.stringify(m.grey)}`);
        check(!m.buttons.some((b) => /^(Build|Trade|End turn|Roll)$/.test(b.name)), `${at}: a live action shows ${m.buttons.map((b) => b.name)}`);
        if (!s.held) for (const g of m.grey) {
          const b = live.find((x) => x.name === g.name);
          check(near(g.left, b.left) && near(g.right, b.right) && near(g.top, b.top), `${at}: the grey ${g.name} is at ${g.left}..${g.right},${g.top}; the live one at ${b.left}..${b.right},${b.top}`);
        }
      } else check(m.grey.length === 0, `${at}: greyed buttons show beside a live row`);
      if (s.held) check(m.buttons.some((b) => b.name === "Fortune · 1"), `${at}: no Fortune button`);
      // The clock, the vote and the error. The quiet "more time" link waits while an offer or its outcome, a discard or a take-from is open.
      const busy = s.offer || s.outcome || s.steal || s.owes;
      if (s.outcome) {
        const o = m.outcome;
        check(o && !o.cut && o.left >= m.tray.left && o.right <= m.tray.right - 8 && o.top >= m.tray.top && o.bottom <= want.hand && (!m.status || !cross(o, m.status)), `${at}: the outcome is not whole in the top line ${JSON.stringify([o, m.status])}`);
      }
      // Over the tray the banner, the clock or vote, and the error stack: none covers another.
      const floats = [["the banner", m.banner], ...m.extras.filter((x) => x.bottom <= m.tray.top + 0.5).map((x) => [x.q, x])].filter(([, b]) => b);
      if (s.banner) check(m.banner && m.banner.bottom <= m.tray.top, `${at}: the banner is not over the tray ${JSON.stringify(m.banner)}`);
      for (const [i, [a, x]] of floats.entries()) for (const [b, y] of floats.slice(i + 1)) check(!cross(x, y), `${at}: ${b} covers ${a} ${JSON.stringify([x, y])}`);
      check(!m.status || !m.status.cut, `${at}: the status line is cut off ${JSON.stringify(m.status)}`);
      check(!m.event || !m.status || !cross(m.event, m.status), `${at}: the newest event covers the status line ${JSON.stringify([m.event, m.status])}`);
      check(!m.cut.length, `${at}: a short name to take from is cut off: ${m.cut}`);
      // Online, the newest event is where the last roll is read. Only a vote, and a status that needs every line, take its place.
      if (s.online && !s.offer && !s.outcome && s.online !== "vote" && m.status?.h <= (width < 360 ? 36 : 20)) {
        check(m.event && m.event.w >= 60 && m.event.h >= 15 && (!m.status || !cross(m.event, m.status)), `${at}: the newest event does not show ${JSON.stringify([m.event, m.status])}`);
        for (const x of m.extras) check(!m.event || !cross(x, m.event), `${at}: ${x.q} covers the newest event`);
      }
      // The vote's question: a whole line of the vote, inside the tray or over it. Only a long name may end in an ellipsis.
      if (s.online === "vote") {
        const q = m.question, v = m.extras.find((x) => x.q.includes("vote"));
        const over = v && v.bottom <= m.tray.top + 0.5;
        check(q && v && q.w >= 60 && q.h >= 15 && q.top >= (over ? v.top : m.tray.top) && q.bottom <= v.bottom && (!s.short || !q.cut), `${at}: the vote's question does not show whole ${JSON.stringify([q, v, m.tray.top])}`);
      }
      if (s.online || s.error) check(m.extras.length > 0 || (busy && s.online === "ask"), `${at}: nothing shows for ${s.online ?? "the error"}`);
      for (const x of m.extras) {
        check(x.left >= insets.left && x.right <= width - insets.right && x.top >= 0 && x.bottom <= height - insets.bottom, `${at}: ${x.q} leaves the screen ${JSON.stringify(x)}`);
        check(!x.spill, `${at}: the words of ${x.q} run out of it ${JSON.stringify(x)}`);
        check(!m.status || !cross(x, m.status), `${at}: ${x.q} covers the status line ${JSON.stringify([x, m.status])}`);
      }
    }
  }
  // A held Fortune still opens from the greyed row.
  await load(page, STATES.find((s) => s.name === "a rival's main, a fortune"), EVENTS[0], ++seq);
  await page.getByTestId("fortunes-button").tap();
  await page.getByTestId("fortune-tray").waitFor();
  console.log(`${tag}: ${STATES.length} states x ${EVENTS.length} events, tray ${[...heights].join(" / ")} px`);
  await context.close();
}

try {
  const queue = [...VIEWS];
  await Promise.all([0, 1, 2].map(async () => { while (queue.length) await run(queue.shift()); }));
} catch (e) {
  check(false, String(e?.stack ?? e));
}
await browser.close();
await vite.close();
console.log(failures.length ? `steady-tray-prove: ${failures.length} failed` : "steady-tray-prove: ok");
process.exit(failures.length ? 1 : 0);
