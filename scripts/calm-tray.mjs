// #3332 (law 8, and the calm look of docs/design/calm-screens.md): one filled button in the tray, and it is the likeliest next step.
// A practice game at 390x844, 844x390, 320x568, 890x626 (the open Duo) and 1280x720:
// - goods for a path and a free edge: Build is the one filled button, and End turn is as pale as Trade;
// - goods for a fortune alone, with no piece on the island: Build again;
// - nothing affordable: End turn is the one filled button, and Build is as pale as Trade;
// - goods for a path but no edge to lay it on: End turn again;
// - a fortune in hand adds its own button and changes none of the above;
// - on a bot's turn no button is filled;
// - a filled button's word is at least 4.5:1 on its fill, and so is a pale one's;
// - Build and End turn keep their boxes whichever of them is filled, and so does the tray;
// - Build and End turn still do what they say, filled or pale;
// - a roll on the event line, this seat's own 8 included, is one colour and one weight, at least 4.5:1 on the tray;
// - the Table menu button has no outline, and its icon is at least 3:1 on the button.
// goods-one-color-prove runs this, so it needs no step of its own.
import path from "node:path";

const light = (rgb) => rgb.map((n) => n / 255).map((n) => (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)).reduce((sum, n, i) => sum + n * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// Everything the tray shows, read in one go.
const read = () => {
  const ink = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgb = (color) => { ink.clearRect(0, 0, 1, 1); ink.fillStyle = color; ink.fillRect(0, 0, 1, 1); return [...ink.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const box = (el) => { const b = el.getBoundingClientRect(); return [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 10) / 10); };
  const tray = document.querySelector("[data-hud-stack]");
  const buttons = [...tray.querySelectorAll("button")].filter((b) => b.checkVisibility() && !b.closest('[data-testid="hand-dock"]'));
  const line = tray.querySelector('[data-testid="log-line"]');
  const menu = document.querySelector('button[aria-label="Table menu"]'), look = getComputedStyle(menu);
  return {
    tray: box(tray),
    paper: rgb(getComputedStyle(tray).backgroundColor),
    buttons: buttons.map((b) => ({ name: b.textContent.trim(), fill: rgb(getComputedStyle(b).backgroundColor), word: rgb(getComputedStyle(b).color), box: box(b) })),
    line: { text: line.textContent.trim(), looks: [...new Set([line, ...line.querySelectorAll("*")].map((el) => `${rgb(getComputedStyle(el).color)}/${getComputedStyle(el).fontWeight}`))], ink: rgb(getComputedStyle(line).color) },
    menu: { border: ["Top", "Right", "Bottom", "Left"].map((s) => look[`border${s}Style`] === "none" ? 0 : parseFloat(look[`border${s}Width`])), fill: rgb(look.backgroundColor), icon: rgb(getComputedStyle(menu.querySelector("svg")).color) },
  };
};

export async function calmTray({ browser, url, shots, check }) {
  async function size(width, height, touch) {
    const at = `${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: "reduce", deviceScaleFactor: 2 });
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
    // Bots are made people, so nobody moves but this script. `land` puts one outpost of this seat on the island, with free edges.
    const stage = async ({ goods = {}, land = false, held = 0, bot = false }) => {
      await page.evaluate(({ goods, land, held, bot }) => {
        const g = window.__emberisle, st = structuredClone(g.getState().state), id = g.getState().localId, me = st.players.find((p) => p.id === id);
        for (const p of st.players) p.kind = "human";
        Object.assign(st, { current: bot ? st.players.find((p) => p.id !== id).id : id, phase: "main", rollOff: null, dice: [3, 5], playedCard: true, seq: st.seq + 100 });
        me.resources = { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0, ...goods };
        me.hidden = { ...me.hidden, knight: held };
        for (const v of st.vertices) v.building = null;
        for (const e of st.edges) e.path = null;
        if (land) st.vertices.filter((v) => v.hexes.length === 3)[2].building = { playerId: id, kind: "outpost" };
        g.setState({ state: st, buildMode: "none", pendingPlace: null, banner: null, error: null, offer: null, synced: g.getState().synced + 1, gameLog: [{ text: `${me.name} rolled 8!`, at: Date.now() }] });
      }, { goods, land, held, bot });
      await page.waitForFunction((held) => !document.querySelector("[data-rising]") && !!document.querySelector('[data-testid="fortunes-button"]') === held > 0, held);
      await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      return page.evaluate(read);
    };
    const named = (s, name) => s.buttons.find((b) => b.name === name);
    const same = (a, b) => a.fill.join() === b.fill.join() && a.word.join() === b.word.join();
    const one = (what, s, filled, pale) => {
      const [f, p, trade] = [named(s, filled), named(s, pale), named(s, "Trade")];
      if (!f || !p || !trade) return check(`${at} ${what}: Build, Trade and End turn are all there`, false, s.buttons.map((b) => b.name));
      const dark = s.buttons.filter((b) => light(b.fill) < 0.2).map((b) => b.name);
      check(`${at} ${what}: ${filled} is the one filled button`, dark.join() === filled, dark);
      check(`${at} ${what}: ${pale} is as pale as Trade`, same(p, trade), { [pale]: p, trade });
      const words = s.buttons.map((b) => [b.name, contrast(b.word, b.fill)]);
      check(`${at} ${what}: every word is at least 4.5:1 on its button`, words.every(([, r]) => r >= 4.5), words);
    };

    const ready = await stage({ goods: { timber: 1, clay: 1 }, land: true });
    one("goods for a path and a free edge", ready, "Build", "End turn");
    await page.screenshot({ path: path.join(shots, `${at}-build.png`) });
    check(`${at}: the event line says this seat's roll in one colour and weight`, /^Jarrod rolled 8\s*!$/.test(ready.line.text) && ready.line.looks.length === 1, ready.line);
    check(`${at}: the event line is at least 4.5:1 on the tray`, contrast(ready.line.ink, ready.paper) >= 4.5, ready.line);
    check(`${at}: the Table menu button has no outline`, ready.menu.border.every((n) => n === 0), ready.menu);
    check(`${at}: the Table menu icon is at least 3:1 on its button`, contrast(ready.menu.icon, ready.menu.fill) >= 3, ready.menu);
    one("goods for a fortune alone", await stage({ goods: { wool: 1, grain: 1, ore: 1 } }), "Build", "End turn");
    const short = await stage({ goods: { wool: 1 }, land: true });
    one("nothing affordable", short, "End turn", "Build");
    await page.screenshot({ path: path.join(shots, `${at}-end.png`) });
    one("goods for a path and no free edge", await stage({ goods: { timber: 1, clay: 1 } }), "End turn", "Build");
    for (const name of ["Build", "End turn"]) check(`${at}: ${name} keeps its box, filled or pale`, named(ready, name)?.box.join() === named(short, name)?.box.join(), [named(ready, name), named(short, name)]);
    check(`${at}: the tray keeps its box`, ready.tray.join() === short.tray.join(), [ready.tray, short.tray]);
    const held = await stage({ goods: { timber: 1, clay: 1 }, land: true, held: 2 });
    one("a path to build and two fortunes held", held, "Build", "End turn");
    check(`${at}: the fortunes have their own button`, held.buttons.some((b) => /^Fortune · 2$/.test(b.name)), held.buttons.map((b) => b.name));
    await page.screenshot({ path: path.join(shots, `${at}-fortunes.png`) });
    one("nothing to build and two fortunes held", await stage({ goods: { wool: 1 }, land: true, held: 2 }), "End turn", "Build");
    const bot = await stage({ goods: { timber: 1, clay: 1 }, land: true, bot: true });
    check(`${at} a bot's turn: no button is filled`, bot.buttons.every((b) => light(b.fill) >= 0.2), bot.buttons);

    // Both still act when they are the other look.
    const tray = page.locator("[data-hud-stack]");
    await stage({ goods: { wool: 1 }, land: true });
    await tray.getByRole("button", { name: "Build", exact: true }).click();
    await page.getByTestId("build-list").waitFor();
    check(`${at}: a pale Build opens the Build list`, true);
    await page.keyboard.press("Escape");
    await page.getByTestId("build-list").waitFor({ state: "detached" });
    await stage({ goods: { timber: 1, clay: 1 }, land: true });
    const turn = await page.evaluate(() => window.__emberisle.getState().state.current);
    await tray.getByRole("button", { name: "End turn", exact: true }).click();
    await page.waitForFunction((was) => window.__emberisle.getState().state.current !== was, turn);
    check(`${at}: a pale End turn ends the turn`, true);
    await context.close();
  }

  await Promise.all([size(390, 844, true), size(844, 390, true), size(320, 568, true)]);
  await Promise.all([size(890, 626, true), size(1280, 720, false)]);
}
