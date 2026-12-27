// #3341: one name for each thing.
// - No results title or fact says grain, timber, clay, wool, ore, harbour or road, whichever title a player gets, and the
//   five goods titles use the names on the hand's cards. On the results screen at 320x568 every title stays on one line.
// - A seat with one point reads "1 pt" on the phone strip, one with two or none "2 pts" and "0 pts"; screen readers are
//   told "1 point" there and on the desktop rail.
// - The Costs sheet's points list has a "Points" heading, as large as the prices, which names the list; at 844x390 the
//   sheet still holds everything without scrolling.
// ONE_NAME_SHOTS=<folder> saves pictures. Run: npm run one-name-prove
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { applyAction, publicVP } from "../src/lib/game/rules.ts";
import { AWARDS, islandAwards } from "../src/lib/game/story.ts";
import { RESOURCE_LABEL } from "../src/lib/game/types.ts";

const OLD = /\b(grain|timber|clay|wool|ore|harbou?r|road)s?\b/i;
const shots = process.env.ONE_NAME_SHOTS;
const fails = [];
let checks = 0;
const check = (name, ok, detail) => {
  checks++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`);
  if (!ok) fails.push(name);
};

// The finished game of the results proofs, with p1 the only seat that earns a title of our choosing.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/results-story-game.json", import.meta.url), "utf8"));
const over = applyAction(fixture.before, fixture.actor, fixture.action).state;
const none = { earned: { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 }, discarded: 0, stole: 0, tableTrades: 0, bankTrades: 0 };
const gameFor = (count) => ({ ...over, players: over.players.map((p) => ({ ...p, goodsLost: 0, pathsLeft: 15, tally: structuredClone(none), ...(p.id === "p1" ? count : {}) })) });
const tally = (t) => ({ tally: { ...structuredClone(none), ...t } });
const games = [
  gameFor({ goodsLost: 38 }), gameFor(tally({ discarded: 38 })), gameFor(tally({ tableTrades: 38 })), gameFor(tally({ stole: 38 })), gameFor(tally({ bankTrades: 38 })), gameFor({ pathsLeft: 0 }),
  ...Object.keys(RESOURCE_LABEL).map((good) => gameFor(tally({ earned: { ...none.earned, [good]: 38 } }))),
  gameFor({}),
  gameFor(tally({ earned: { ...none.earned, ore: 1 } })),
];
const awards = games.map((g) => islandAwards(g).p1);
const titles = [...new Set(awards.map((a) => a.title))];
check("every title is looked at", titles.length === AWARDS.length - 1 + 5 + 2, titles);
const said = games.flatMap((g) => Object.values(islandAwards(g)).map((a) => `${a.title}: ${a.fact}`));
check("no title or fact uses an old name", !said.some((s) => OLD.test(s)), [...new Set(said.filter((s) => OLD.test(s)))]);
const goods = awards.slice(6, 11).map((a) => `${a.title}: ${a.fact}`);
check("the goods titles use the names on the cards", Object.values(RESOURCE_LABEL).every((name, i) => goods[i] === `${name} baron: 38 ${name.toLowerCase()} from rolls`), goods);

const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 18767, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({ paintBoard: !!shots, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
try {
  const open = async (width, height, touch, game) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", deviceScaleFactor: shots ? 2 : 1 });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    await page.goto(`http://127.0.0.1:${vite.httpServer.address().port}/`);
    await page.waitForFunction(() => window.__emberisle);
    await load(page, game);
    return page;
  };
  const load = (page, game) => page.evaluate((game) => window.__emberisle.getState().loadState(game, "p0", true, "NAME"), game);
  const shot = async (page, name) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(shots, `${name}.png`) });
  };

  const small = await open(320, 568, true, games[0]);
  const heights = {};
  for (const [i, game] of games.entries()) {
    await load(small, structuredClone(game));
    await small.getByTestId("win-menu").waitFor();
    const row = small.getByTestId("win-row").filter({ hasText: over.players[1].name });
    if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
    const chip = small.locator('[data-testid="win-award"]:visible .win-award-chip', { hasText: awards[i].title });
    await chip.waitFor({ timeout: 5000 });
    heights[awards[i].title] = Math.round((await chip.boundingBox()).height);
    await shot(small, `results-${awards[i].title.replace(/\W+/g, "-")}-320x568`);
  }
  check("at 320x568 every title keeps to one line", new Set(Object.values(heights)).size === 1, heights);

  // Three seats with none, one and two points, in a game that is still on.
  const board = structuredClone({ ...over, phase: "main", winner: null, winReason: undefined, longestRoad: null, largestArmy: null, building: null });
  for (const v of board.vertices) v.building = null;
  const spots = board.vertices.filter((_, i) => i % 9 === 0);
  spots[0].building = { playerId: "p1", kind: "outpost" };
  spots[1].building = { playerId: "p2", kind: "outpost" };
  spots[2].building = { playerId: "p2", kind: "outpost" };
  for (const p of board.players) p.hidden = { ...p.hidden, vp: 0 };
  const want = board.players.map((p) => publicVP(board, p.id));
  check("the seats under test hold 0, 1 and 2 points", want.slice(0, 3).join() === "0,1,2", want);
  const read = (page, at) => page.evaluate((at) => ["p0", "p1", "p2"].map((id) => {
    const el = document.querySelector(`[data-testid="${at}-${id}"] [data-testid="seat-vp"]`);
    const without = (sel) => { const c = el.cloneNode(true); for (const x of c.querySelectorAll(sel)) x.remove(); return c.textContent; };
    return { seen: without(".sr-only"), read: without('[aria-hidden="true"]') };
  }), at);
  const phone = await open(390, 844, true, board);
  await phone.getByTestId("seat-p1").waitFor();
  const strip = await read(phone, "seat");
  check('the phone strip shows "0 pts", "1 pt" and "2 pts"', strip.map((s) => s.seen).join() === "0 pts,1 pt,2 pts", strip.map((s) => s.seen));
  check("and says points, point, points", strip.map((s) => s.read).join() === "0 points,1 point,2 points", strip.map((s) => s.read));
  await shot(phone, "seats-390x844");
  const desk = await open(1280, 720, false, board);
  await desk.getByTestId("rail-p1").waitFor();
  const rail = await read(desk, "rail");
  check("the desktop rail says the same", rail.map((s) => s.read).join() === "0 points,1 point,2 points" && rail.map((s) => s.seen).join() === "0,1,2", rail);

  for (const [page, tag, size] of [[phone, "390x844"], [phone, "844x390", { width: 844, height: 390 }], [phone, "320x568", { width: 320, height: 568 }], [desk, "1280x720"]]) {
    if (size) await page.setViewportSize(size);
    await page.evaluate(() => window.__emberisle.getState().setCosts(true));
    const card = page.getByTestId("cost-card");
    await card.waitFor();
    const got = await card.evaluate((el) => {
      const head = [...el.querySelectorAll("h3")].find((h) => h.textContent.trim() === "Points");
      const list = el.querySelector('[data-testid="worth-row"]').parentElement;
      const price = el.querySelector('[data-testid^="cost-row-"]');
      const body = el.querySelector('[role="region"]');
      return {
        head: !!head,
        size: head && getComputedStyle(head).fontSize === getComputedStyle(price).fontSize,
        above: head && head.getBoundingClientRect().bottom <= list.getBoundingClientRect().top,
        names: !!head?.id && list.getAttribute("aria-labelledby") === head.id,
        whole: body.scrollHeight <= body.clientHeight,
      };
    });
    check(`${tag}: the Costs sheet heads its points list and shows it whole`, Object.values(got).every(Boolean), got);
    await shot(page, `costs-${tag}`);
    await page.evaluate(() => window.__emberisle.getState().setCosts(false));
    await card.waitFor({ state: "detached" });
  }
  check("no page errors", errors.length === 0, errors);
} finally {
  await browser.close();
  await vite.close();
}
if (fails.length) {
  console.log(`one-name-prove: FAIL, ${fails.length} of ${checks}: ${fails.join("; ")}`);
  process.exit(1);
}
console.log(`one-name-prove: ok, ${checks} checks`);
process.exit(0);
