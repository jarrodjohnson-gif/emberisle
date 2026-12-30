// #3228 (design law 14: one name, one colour, one place): the tray's goods are the colour of their cost chips in the Build list, and
// #3332 a ready Build button is filled, with its word inside it. A practice game's own turn at 390x844, 844x390 and 568x320:
// - the largest filled shape of each tray symbol has exactly the background colour of that good's cost chip;
// - that symbol's outline colour, or the fill where there is no outline, is at least 3:1 on the tray, as a light fill alone is not;
// - the counts stay ink, not the good's colour;
// - the ready Build button is filled and End turn is not; its word is whole inside it, and at least 7:1 on the fill;
// - calm-tray.mjs: the one filled button is Build or End turn, in every state of the tray.
// Run: npm run goods-one-color-prove [-- <folder for screenshots>].
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { calmTray } from "./calm-tray.mjs";

const SHOTS = process.argv[2] ?? "test-results/goods-one-color";
mkdirSync(SHOTS, { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let failed = 0;
const check = (what, ok, saw) => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || saw === undefined ? "" : ` ${JSON.stringify(saw)}`}`);
};
const light = (rgb) => rgb.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

async function size(width, height) {
  const at = `${width}x${height}`;
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: "reduce", deviceScaleFactor: 2 });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);
  page.on("pageerror", (e) => check(`${at}: no page error`, false, e.message));
  await page.addInitScript(() => {
    localStorage.setItem("emberisle-name", "Jarrod");
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  });
  await page.goto(url);
  await page.waitForFunction(() => window.__emberisle);
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle.getState().state && window.__isle);
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    const me = st.players.find((p) => p.id === g.getState().localId);
    for (const p of st.players) p.kind = "human";
    Object.assign(st, { current: me.id, phase: "main", rollOff: null, dice: [3, 5], seq: st.seq + 100 });
    // Enough of every good that each Build row shows its cost chips, and two outposts so there is a spot to build on.
    me.resources = { timber: 3, clay: 3, wool: 3, grain: 3, ore: 4 };
    const spots = st.vertices.filter((v) => v.hexes.length === 3);
    for (const i of [2, 20]) spots[i].building = { playerId: me.id, kind: "outpost" };
    g.setState({ state: st, buildMode: "none", pendingPlace: null, banner: null, error: null, offer: null, synced: g.getState().synced + 1, gameLog: [{ text: "Dune goes first.", at: Date.now() }] });
  });
  await page.locator("[data-testid='build-open'][data-build='ready']").waitFor();
  await page.waitForFunction(() => !document.querySelector("[data-rising]") && document.querySelectorAll(".goods-tray .goods-card").length === 5);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const tray = await page.evaluate(() => {
    const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const rgb = (color) => { ink.clearRect(0, 0, 1, 1); ink.fillStyle = color; ink.fillRect(0, 0, 1, 1); return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const clear = (color) => color === "none" || color === "transparent" || /[,/]\s*0\)$/.test(color);
    const ground = (el) => { for (let at = el; at; at = at.parentElement) { const c = getComputedStyle(at).backgroundColor; if (!clear(c)) return rgb(c); } return [255, 255, 255]; };
    const goods = Object.fromEntries(["timber", "clay", "wool", "grain", "ore"].map((r) => {
      const card = document.querySelector(`.goods-tray .goods-${r}`);
      const area = (el) => { const b = el.getBBox(); return b.width * b.height; };
      const body = [...card.querySelectorAll(":scope > .goods-icon > *")].filter((el) => !clear(getComputedStyle(el).fill)).sort((a, b) => area(b) - area(a))[0];
      const { fill, stroke } = getComputedStyle(body);
      return [r, { fill: rgb(fill), edge: rgb(clear(stroke) ? fill : stroke), ground: ground(card), count: rgb(getComputedStyle(card.querySelector(".goods-count")).color) }];
    }));
    const button = document.querySelector("[data-testid='build-open']"), b = button.getBoundingClientRect(), corner = parseFloat(getComputedStyle(button).borderTopRightRadius);
    const words = document.createRange();
    words.selectNodeContents([...button.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()));
    const word = words.getBoundingClientRect();
    const x = b.right - word.right, y = word.top - b.top; // the word's top right corner, from the button's right and top edges
    const end = [...document.querySelectorAll("[data-hud-stack] button")].find((el) => el.textContent.trim() === "End turn");
    return {
      goods,
      build: {
        fill: rgb(getComputedStyle(button).backgroundColor), ink: rgb(getComputedStyle(button).color), end: rgb(getComputedStyle(end).backgroundColor),
        inside: word.left >= b.left && word.right <= b.right && word.top >= b.top && word.bottom <= b.bottom,
        offCorner: x >= corner || y >= corner || Math.hypot(corner - x, corner - y) <= corner + 0.1,
        marks: button.childElementCount,
      },
    };
  });
  await page.screenshot({ path: path.join(SHOTS, `${at}-tray.png`) });
  await page.getByTestId("build-open").click();
  await page.locator("[data-testid^='cost-']").first().waitFor();
  const chips = await page.evaluate(() => {
    const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    return Object.fromEntries(["timber", "clay", "wool", "grain", "ore"].map((r) => {
      const chip = document.querySelector(`.build-row [data-testid^="cost-"][data-testid$="-${r}"]`);
      if (!chip) return [r, null];
      ink.fillStyle = getComputedStyle(chip).backgroundColor;
      ink.fillRect(0, 0, 1, 1);
      return [r, [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3)];
    }));
  });
  await page.screenshot({ path: path.join(SHOTS, `${at}-build.png`) });
  for (const [r, good] of Object.entries(tray.goods)) {
    check(`${at} ${r}: the tray symbol is the colour of its Build list chip`, !!chips[r] && good.fill.join() === chips[r].join(), { tray: good.fill, chip: chips[r] });
    check(`${at} ${r}: the symbol's edge is at least 3:1 on the tray`, contrast(good.edge, good.ground) >= 3, { edge: good.edge, ground: good.ground, contrast: contrast(good.edge, good.ground) });
    check(`${at} ${r}: the count is ink, at least 7:1 on the tray`, contrast(good.count, good.ground) >= 7 && good.count.join() === tray.goods.timber.count.join(), good);
  }
  check(`${at}: the ready Build button is filled, and End turn is not`, light(tray.build.fill) < 0.05 && light(tray.build.end) > 0.7, tray.build);
  check(`${at}: Build's word is inside the button and off its rounded corner`, tray.build.inside && tray.build.offCorner, tray.build);
  check(`${at}: Build's word is at least 7:1 on the button, with no mark over it`, contrast(tray.build.ink, tray.build.fill) >= 7 && tray.build.marks === 0, tray.build);
  await context.close();
}

try {
  await Promise.all([size(390, 844), size(844, 390), size(568, 320)]);
  await calmTray({ browser, url, shots: SHOTS, check });
} catch (e) {
  check("the proof ran to its end", false, String(e));
}
await browser.close();
await vite.close();
console.log(failed ? `goods-one-color-prove: ${failed} FAILED` : "goods-one-color-prove: ok");
process.exit(failed ? 1 : 0);
