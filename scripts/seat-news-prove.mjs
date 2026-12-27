// #3346: a player leaves an online game, comes back, or a bot takes their seat. A real host, three pages at 390x844 and one at 1280x720:
// - within 2 s the others see "Robin left. A bot plays their seat in 90 s." and the seconds count down on that seat's chip;
// - a return in time says "Robin is back" and no bot plays; at the hand-over "A bot now plays for Robin" shows, and the count goes;
// - a screen reader is given each line once, in its own region, and the host's own words are not read from the log as well;
//   with the chat open its log is the one that reads, and lines that come together with a seat's own are still read;
// - the line waits for the roll moment and leaves after 4 s; one seat's newer line replaces its older one;
// - a watcher, who is sent no seed, is told nothing at a rematch, and after the win the log's own words are read again;
// - a page that loads while a seat is empty is told nothing about it, and counts nothing;
// - the chip keeps its 44 px and the count whole at every phone size, with four seats, and its points too from 100 px wide.
// SEAT_NEWS_SHOTS=<folder> saves pictures. Run: npm run seat-news-prove
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { createGame } from "../src/lib/game/board.ts";

const shots = process.env.SEAT_NEWS_SHOTS;
// The host's grace here. The words say the real 90 s, which the first check ties to the host's default.
const GRACE_MS = shots ? 30000 : 13000;
const dir = mkdtempSync(path.join(tmpdir(), "emberisle-seat-news-"));
const code = "NEWS";
const game = createGame({ humans: [{ name: "Jarrod" }, { name: "Robin" }, { name: "Wilhelmina" }, { name: "Dune" }], bots: 0, seed: 14, wayfarerMode: "off" });
game.phase = "main";
game.rollOff = null;
game.current = "p0";
game.dice = [3, 5];
game.log = [];
const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `fixture-${p.id}` }));
writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s1", next: 4, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now(), wayfarerMode: "off" }));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: dir, PROFILES_DIR: path.join(dir, "profiles"), RESULTS_DIR: path.join(dir, "results"), TURN_MS: "600000", GRACE_MS: String(GRACE_MS), HOLD_MS: "600000" },
  stdio: ["ignore", "pipe", "inherit"],
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));

const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!ok) fails.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let vite, browser;
try {
  const hostPort = await new Promise((resolve, reject) => {
    host.once("exit", (c) => reject(Error(`host exit ${c}`)));
    host.stdout.on("data", (d) => {
      const m = String(d).match(/listening (\d+)/);
      if (m) resolve(Number(m[1]));
    });
  });
  const port = Number(process.env.VITE_PORT) || 18763;
  vite = await createServer({ server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "error" });
  await vite.listen();
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const errors = [];
  const open = async (pid, desk = false) => {
    const context = await browser.newContext({ viewport: desk ? { width: 1280, height: 720 } : { width: 390, height: 844 }, hasTouch: !desk, isMobile: !desk, deviceScaleFactor: shots ? 2 : 1 });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(({ pid, code, draw }) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret: `fixture-${pid}` }));
      localStorage.setItem("emberisle-seat-live", code);
      localStorage.setItem("emberisle-chat-open", "0");
      localStorage.setItem("emberisle-first-game-coach", '"done"');
      HTMLMediaElement.prototype.play = () => Promise.resolve();
      if (!draw) for (const m of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[m] = () => {};
    }, { pid, code, draw: !!shots && (desk || pid === "p0") });
    await page.goto(`http://127.0.0.1:${port}/?host=ws://127.0.0.1:${hostPort}`);
    await page.waitForFunction((pid) => window.__emberisle?.getState().state && window.__emberisle.getState().localId === pid, pid);
    return page;
  };
  // Every line this page shows and every text it puts in a live region, in order, with the time each came.
  const watch = (page) =>
    page.evaluate(() => {
      window.__news = [];
      const last = {};
      const look = () => {
        const now = {
          banner: document.querySelector('[data-testid="seat-news"]')?.textContent ?? "",
          count: document.querySelector('[data-testid="seat-p1"] [data-testid="away-count"]')?.textContent ?? "",
          ...Object.fromEntries([...document.querySelectorAll('[data-testid^="announce-"]')].map((el) => [el.dataset.testid, el.textContent])),
        };
        for (const [k, v] of Object.entries(now)) if (v !== (last[k] ?? "")) window.__news.push({ k, v: (last[k] = v), at: Date.now() });
      };
      look();
      window.__watching?.disconnect();
      (window.__watching = new MutationObserver(look)).observe(document.body, { subtree: true, childList: true, characterData: true });
      window.__news = [];
    });
  const seen = (page, k) => page.evaluate((k) => window.__news.filter((n) => n.v && (!k || n.k === k)), k);
  const until = (page, k, v, ms = 5000) => page.waitForFunction(([k, v]) => window.__news.find((n) => n.k === k && n.v === v), [k, v], { timeout: ms, polling: 50 }).then((h) => h.jsonValue(), () => null);
  const shot = async (page, name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `${name}.png`) });
  };
  const spokenOf = async (page) => (await seen(page)).filter((n) => /^announce-/.test(n.k) && /Robin|Wilhelmina/.test(n.v)).map((n) => `${n.k}: ${n.v}`);

  const a = await open("p0");
  let robin = await open("p1");
  const wil = await open("p2");
  const dune = await open("p3", true);
  await a.waitForFunction(() => window.__emberisle.getState().seats.every((s) => !s.away));
  // The lines about these four coming in are over.
  await a.waitForFunction(() => !document.querySelector('[data-testid="seat-news"]') && document.querySelector('[data-testid="announce-seat"]') !== null, null, { timeout: 20000 }).catch(() => {});
  const { BOT_AFTER_MS } = await a.evaluate(() => import("/src/components/game/SeatNews.tsx")).catch(() => ({}));
  const grace = readFileSync(new URL("../server/host.mjs", import.meta.url), "utf8").match(/GRACE_MS", (\d+) \* 1000/);
  check("the page counts the host's own grace", BOT_AFTER_MS === Number(grace?.[1]) * 1000, { page: BOT_AFTER_MS, host: grace?.[1] });

  // Robin leaves and comes back in time.
  await watch(a);
  await a.waitForTimeout(1200);
  const quiet = await seen(a);
  let gone = Date.now();
  await robin.close();
  const LEFT = "Robin left. A bot plays their seat in 90 s.";
  const leftAt = await until(a, "banner", LEFT);
  check("the others see it within 2 s", !!leftAt && leftAt.at - gone < 2000, leftAt && { ms: leftAt.at - gone });
  await dune.getByTestId("seat-news").waitFor({ timeout: 2000 }).catch(() => {});
  const rail = await dune.evaluate(() => {
    const card = document.querySelector('[data-testid="rail-p1"]').getBoundingClientRect();
    const count = document.querySelector('[data-testid="rail-p1"] [data-testid="away-count"]');
    const r = count?.getBoundingClientRect();
    return { banner: document.querySelector('[data-testid="seat-news"]')?.textContent, count: count?.textContent, inside: !!r && r.width > 5 && r.left >= card.left && r.right <= card.right && r.bottom <= card.bottom };
  });
  check("the desktop rail shows both too", rail.banner === LEFT && /^\d\d s$/.test(rail.count) && rail.inside, rail);
  await Promise.all([shot(a, "left-390x844"), shot(dune, "left-1280x720")]);
  await a.waitForTimeout(3200);
  const counts = (await seen(a, "count")).map((n) => parseInt(n.v));
  check("the seconds count down on the chip, one at a time", counts[0] === 90 && counts.length >= 3 && counts.every((n, i) => n === 90 - i), counts);
  await a.waitForFunction(() => !document.querySelector('[data-testid="seat-news"]'), null, { timeout: 5000 }).catch(() => {});
  const offAt = (await a.evaluate(() => window.__news)).find((n) => n.k === "banner" && !n.v);
  check("the line leaves after about 4 s", !!offAt && !!leftAt && Math.abs(offAt.at - leftAt.at - 4000) < 700, offAt && leftAt && { ms: offAt.at - leftAt.at });
  robin = await open("p1");
  check("a return says so", !!(await until(a, "banner", "Robin is back")));
  await shot(a, "back-390x844");
  const home = await a.evaluate(() => ({ kind: window.__emberisle.getState().state.players[1].kind, count: !!document.querySelector('[data-testid="away-count"]'), mark: !!document.querySelector('[data-testid="seat-away"]') }));
  check("no bot, no count and no mark after a return", home.kind === "human" && !home.count && !home.mark, home);
  await sleep(GRACE_MS + 500 - (Date.now() - gone));
  check("no bot comes later either", !(await seen(a, "banner")).some((n) => /bot now/.test(n.v)));
  check("a screen reader hears each line once", JSON.stringify(await spokenOf(a)) === JSON.stringify([`announce-seat: ${LEFT}`, "announce-seat: Robin is back."]), await spokenOf(a));
  check("nothing is said while everyone is here", quiet.length === 0, quiet);

  // Robin leaves for good. The chip is measured at every phone size, then a page loads while the seat is empty.
  await watch(a);
  await robin.close();
  await until(a, "banner", LEFT);
  const fits = [];
  for (const [width, height] of [[320, 568], [360, 740], [390, 844], [440, 956], [844, 390], [568, 320], [890, 626], [626, 890]]) {
    await a.setViewportSize({ width, height });
    await a.waitForTimeout(250);
    fits.push(await a.evaluate((size) => {
      const chip = document.querySelector('[data-testid="seat-p1"]');
      const box = chip.getBoundingClientRect();
      const [vp, count] = ["seat-vp", "away-count"].map((t) => chip.querySelector(`[data-testid="${t}"]`));
      const wide = box.width >= 100;
      const parts = (wide ? [vp, count] : [count]).map((el) => el?.getBoundingClientRect() ?? new DOMRect());
      const line = document.querySelector('[data-testid="seat-news"]')?.getBoundingClientRect();
      return {
        size,
        ok: box.height === 44 && /^0 pts points$/.test(vp.textContent) && vp.getBoundingClientRect().width > 1 === wide && parts.every((r) => r.width > 5 && r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom) && (!wide || parts[0].right <= parts[1].left),
        line: !line || (line.left >= 0 && line.right <= innerWidth && line.top >= 44 && line.bottom <= innerHeight),
      };
    }, `${width}x${height}`));
    await shot(a, `chip-${width}x${height}`);
  }
  await a.setViewportSize({ width: 390, height: 844 });
  check("the count fits the chip at every phone size, and the points from 100 px", fits.every((f) => f.ok), fits.filter((f) => !f.ok).map((f) => f.size));
  check("the line stays on screen, under the seats", fits.every((f) => f.line), fits.filter((f) => !f.line).map((f) => f.size));
  await dune.reload();
  await dune.waitForFunction(() => window.__emberisle?.getState().state && window.__emberisle.getState().localId === "p3" && document.querySelector('[data-testid="rail-p1"] [data-testid="seat-away"]'));
  await dune.waitForTimeout(700);
  const late = await dune.evaluate(() => ["seat-news", "away-count"].filter((t) => document.querySelector(`[data-testid="${t}"]`)));
  check("a page that loads meanwhile is told nothing", late.length === 0, late);
  const bot = await until(a, "banner", "A bot now plays for Robin", GRACE_MS + 3000);
  check("the hand-over says so", !!bot);
  await shot(a, "bot-390x844");
  const taken = await a.evaluate(() => ({ kind: window.__emberisle.getState().state.players[1].kind, count: !!document.querySelector('[data-testid="away-count"]') }));
  check("the count goes with it", taken.kind === "bot" && !taken.count, taken);
  // Dune's own reload is a leave and a return of its own, so only Robin's lines are read here.
  const spoken = (await spokenOf(a)).filter((t) => /Robin/.test(t));
  check("a screen reader hears the hand-over once", JSON.stringify(spoken) === JSON.stringify([`announce-seat: ${LEFT}`, "announce-seat: A bot now plays for Robin."]), spoken);

  // The roll moment has the centre first; the chat's log reads for itself.
  await a.waitForFunction(() => !document.querySelector('[data-testid="seat-news"]'), null, { timeout: 15000 });
  await a.evaluate(async () => (await import("/src/components/game/Dice.tsx")).useMomentUp.setState({ up: true }));
  await a.evaluate(() => window.__emberisle.setState({ chatOpen: true }));
  await watch(a);
  await wil.close();
  await a.waitForFunction(() => window.__emberisle.getState().seats[2].away);
  await a.waitForTimeout(1500);
  const held = await seen(a, "banner");
  const own = (await seen(a)).filter((n) => /^announce-/.test(n.k) && /Wilhelmina/.test(n.v));
  await a.evaluate(async () => {
    window.__emberisle.setState({ chatOpen: false });
    (await import("/src/components/game/Dice.tsx")).useMomentUp.setState({ up: false });
  });
  await a.waitForFunction(() => window.__news.some((n) => n.k === "banner" && n.v), null, { timeout: 3000 }).catch(() => {});
  const after = (await seen(a, "banner"))[0]?.v ?? "";
  check("a line waits for the roll moment, then says the seconds that are left", held.length === 0 && /^Wilhelmina left\. A bot plays their seat in 8[5-9] s\.$/.test(after), { held: held.length, after });
  await a.waitForTimeout(300);
  const reread = (await seen(a)).filter((n) => /^announce-/.test(n.k) && /Wilhelmina/.test(n.v));
  check("with the chat open its log reads the line, and closing it reads nothing again", own.length === 0 && reread.length === 0, reread);

  // Online, a move's log lines go in together: only the seat's own line is left out of what is read.
  await watch(a);
  await a.evaluate(() => {
    const { gameLog } = window.__emberisle.getState();
    const at = Date.now();
    window.__emberisle.setState({ gameLog: [...gameLog, { at, text: "Dune is back." }, { at, text: "Jarrod built a path." }] });
  });
  await a.waitForTimeout(300);
  const together = (await seen(a, "announce-log")).map((n) => n.v);
  check("a seat's line that comes with others leaves the others to be read", JSON.stringify(together) === JSON.stringify(["Jarrod built a path."]), together);

  // A watcher is sent no seed, so its state here has none. A rematch reuses the player ids: a bot in a person's old id is no hand-over.
  // Wilhelmina's hand-over comes first: the host's state would undo the ones set here.
  await a.waitForFunction(() => window.__emberisle.getState().state.players[2].kind === "bot", null, { timeout: GRACE_MS + 5000 });
  await a.waitForFunction(() => !document.querySelector('[data-testid="seat-news"]'), null, { timeout: 15000 });
  const flip = (phase, kind, name) =>
    a.evaluate(([phase, kind, name]) => {
      const { seed: _, ...state } = window.__emberisle.getState().state;
      window.__emberisle.setState({ state: { ...state, phase, players: state.players.map((p) => (p.id === "p3" ? { ...p, kind, name } : p)) } });
    }, [phase, kind, name]);
  await flip("main", "human", "Dune");
  await watch(a);
  await flip("main", "bot", "Dune (bot)");
  check("a watcher sees the hand-over too", !!(await until(a, "banner", "A bot now plays for Dune")));
  await flip("over", "human", "Dune");
  await a.waitForFunction(() => !document.querySelector('[data-testid="seat-news"]'));
  await watch(a);
  await flip("main", "bot", "Bot Sam");
  await a.waitForTimeout(600);
  const rematch = await seen(a);
  check("a watcher's rematch tells nothing", !rematch.some((n) => /Bot Sam/.test(n.v) && /banner|seat/.test(n.k)), rematch);

  // After the win no line shows, so the log's own words are read, once each.
  await flip("over", "human", "Dune");
  await watch(a);
  await dune.close();
  await until(a, "announce-log", "Dune lost connection.");
  await a.waitForTimeout(600);
  const afterWin = (await seen(a)).filter((n) => /Dune|Robin|Wilhelmina/.test(n.v)).map((n) => `${n.k}: ${n.v}`);
  check("after the win a screen reader still hears who left, once", JSON.stringify(afterWin) === JSON.stringify(["announce-log: Dune lost connection."]), afterWin);
  check("no page errors", errors.length === 0, errors);
} finally {
  await browser?.close();
  await vite?.close();
}
if (fails.length) {
  console.log(`seat-news-prove: FAIL, ${fails.length}: ${fails.join("; ")}`);
  process.exit(1);
}
console.log("seat-news-prove: ok");
process.exit(0);
