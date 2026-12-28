// #1420 (design docs/design/seat-details-1274): "Hidden fortunes may add points." is gone from the rail and the strip and is
// the last line of every seat's ledger; on a phone the player menu is a bottom sheet with a 44 px Close.
// At 430x932, 390x844, 375x812, 820x1180 and 844x390 (touch, with the device's safe-area insets) and at 1280x720:
// - the reminder is nowhere on the table with the menu shut, and right after the ledger in every seat's menu, own or not;
// - opening the phone sheet moves no seat;
// - the phone sheet: upright it has the tray's left, right and bottom edges and stops 8 px under the seats (#3428); sideways it
//   rests on the screen's bottom edge and is 320 px wide (less where the left half is narrower) at the left safe edge, below the strip, in the left half; every control in it is inside the
//   safe area even when the sheet scrolls, rows and Close are at least 44 px, and its bottom room clears the home bar;
// - keyboard: focus lands on the first row (Close when there is none), Shift+Tab from the first row reaches Close and Tab
//   comes back; Escape, Close, a tap outside and the same card again all shut it, and the first three hand focus back to the card;
// - #2225: in "Your fortunes" a kind and its count stay together, so no line of the value starts with "×";
// - a watcher's sheet holds only Close; online, every trade route is still there;
// - #2841: at 100%, 150% and 200% text the sheet shows the seat's name whole, Close stays on screen and at least 44x44, every
//   row can be scrolled to, and at 100% the name stays on Close's line.
// - #3160: tapped with all five kinds of fortune held, the sheet opens unscrolled with the name and Close in view, focus inside
//   it, and Tab from Close scrolls the first row into view; at 100% and 200% text. While there is more below, a fade lies
//   along the sheet's foot and takes no taps; it is gone at the end of the scroll. At 466x678 also with no fortunes held.
// Run: npm run seat-menu-sheet-prove. Screenshots to test-results/seat-menu-sheet-*.png.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const HINT = "Hidden fortunes may add points.";
// #2841: the sizes that also get large text.
const TEXT_SIZES = ["568x320", "667x375", "320x568", "844x390", "390x844", "890x626", "678x466"];

// #3160: the sizes where a sheet with five kinds of fortune is taller than its cap, so it could open scrolled.
const FULL_SIZES = ["844x390", "568x320", "320x568", "466x678"];

const sizes = [
  { width: 430, height: 932, insets: { top: 59, right: 0, bottom: 34, left: 0 } },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { width: 375, height: 812, insets: { top: 44, right: 0, bottom: 34, left: 0 } },
  { width: 820, height: 1180, insets: { top: 24, right: 0, bottom: 20, left: 0 } },
  { width: 844, height: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  { width: 1280, height: 720, insets: null },
  // #2136: Duo, iPhone 16/17, and SE/small-phone sizes with safe-area insets from hud-safe-area-prove.mjs
  // (874x402 uses 956x440's 62 px island).
  { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 852, height: 393, insets: { top: 0, right: 59, bottom: 21, left: 59 } },
  { width: 874, height: 402, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
  { width: 956, height: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  // #2195: short sideways phones, where 320 px would pass the screen's middle; the sheet narrows to the left half.
  { width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  { width: 568, height: 320, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
mkdirSync("test-results", { recursive: true });
const errors = [];

// Jarrod (own seat, on turn, one hidden point), Bartholomew (a long name), Mira, Finn (nothing).
async function crafted(page) {
  await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
  await page.waitForFunction(() => window.__emberisle.getState().state);
  await page.evaluate(async () => {
    const game = window.__emberisle;
    const { createGame } = await import("/src/lib/game/board.ts");
    const st = createGame({ seed: 20261107, humans: [{ name: "Jarrod" }, { name: "Bartholomew Longfellow" }, { name: "Mira" }, { name: "Finn" }], bots: 0 });
    st.players.forEach((p, i) => (p.resources = i === 3 ? { timber: 0, clay: 0, wool: 0, grain: 0, ore: 0 } : { timber: 2, clay: 1, wool: 3, grain: 1, ore: 2 }));
    st.players[0].hidden = { knight: 1, road: 0, plenty: 0, monopoly: 0, vp: 1 };
    st.phase = "main";
    st.rollOff = null;
    st.current = st.players[0].id;
    st.seq++;
    game.setState({ state: st, localId: st.players[0].id, mode: "ai", spectator: false, buildMode: "none", banner: null, error: null, menuFor: null });
  });
  await page.locator('[data-menu-trigger="p0"]').waitFor();
}

const seatBoxes = (page) =>
  page.evaluate(() => [...document.querySelectorAll('[data-testid^="rail-p"], [data-testid^="seat-p"]')].map((el) => {
    const b = el.getBoundingClientRect();
    return `${el.dataset.testid}:${b.x},${b.y},${b.width},${b.height}`;
  }));

const measure = (page, insets) =>
  page.evaluate((insets) => {
    const menu = document.querySelector('[data-testid="player-menu"]');
    // #3160: a sheet's rows scroll in a box inside it; the rail's menu scrolls itself.
    const scroller = menu.querySelector('[data-testid="menu-scroll"]') ?? menu;
    const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
    const safe = insets ? { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom } : { l: 0, t: 0, r: innerWidth, b: innerHeight };
    // A control is checked where it can be seen: clipped by the sheet's scrollport (its padding box), then scrolled to its end too.
    const port = () => { const m = box(scroller); const t = m.t + scroller.clientTop, l = m.l + scroller.clientLeft; return { l, t, r: l + scroller.clientWidth, b: t + scroller.clientHeight }; };
    const outside = (sel = "button") => [...menu.querySelectorAll(sel)].map((el) => {
      const b = box(el), m = port();
      const r = { l: Math.max(b.l, m.l), t: Math.max(b.t, m.t), r: Math.min(b.r, m.r), b: Math.min(b.b, m.b) };
      if (r.r - r.l < 1 || r.b - r.t < 1) return null;
      return r.l >= safe.l - 0.5 && r.t >= safe.t - 0.5 && r.r <= safe.r + 0.5 && r.b <= safe.b + 0.5 ? null : `${el.dataset.testid ?? el.getAttribute("aria-label") ?? el.textContent.trim()}@${r.l},${r.t}-${r.r},${r.b}`;
    }).filter(Boolean);
    const CONTENT = '[data-testid="menu-seat"], [data-testid="menu-facts"], [data-testid="score-breakdown"], [data-testid="hidden-point-hint"], button';
    const atRest = outside();
    const contentAtRest = outside(CONTENT);
    scroller.scrollTop = scroller.scrollHeight;
    const scrolledEnd = outside();
    const contentScrolledEnd = outside(CONTENT);
    // The room between the last thing in the sheet and the sheet's bottom border, with the scroll at its end.
    const under = menu.getBoundingClientRect().bottom - parseFloat(getComputedStyle(menu).borderBottomWidth) - Math.max(...[...menu.querySelectorAll(CONTENT)].map((el) => el.getBoundingClientRect().bottom));
    scroller.scrollTop = 0;
    const ledger = menu.querySelector('[data-testid="score-breakdown"]');
    const hint = menu.querySelector('[data-testid="hidden-point-hint"]');
    const strip = document.querySelector('[data-testid="seat-strip"]');
    const ledger0 = menu.querySelector('[data-testid="score-breakdown"] dd');
    const factsEnd = ledger0 ? { facts: Math.max(...[...menu.querySelectorAll('[data-testid="menu-facts"] dd')].map((d) => d.getBoundingClientRect().right)), ledger: ledger0.getBoundingClientRect().right } : null;
    // The lines of "Your fortunes": each character's top, grouped, then the first character of every line.
    const fortunes = [...menu.querySelectorAll('[data-testid="menu-facts"] dt')].find((dt) => dt.textContent === "Your fortunes")?.nextElementSibling;
    let fortuneLines = null;
    if (fortunes) {
      const lines = [];
      const walk = document.createTreeWalker(fortunes, NodeFilter.SHOW_TEXT);
      for (let node; (node = walk.nextNode()); ) {
        for (let i = 0; i < node.length; i++) {
          if (node.data[i] === " ") continue;
          const r = document.createRange();
          r.setStart(node, i);
          r.setEnd(node, i + 1);
          const top = Math.round(r.getBoundingClientRect().top);
          if (!lines.some((l) => Math.abs(l.top - top) < 4)) lines.push({ top, first: node.data[i] });
        }
      }
      fortuneLines = { text: fortunes.textContent, firsts: lines.map((l) => l.first) };
    }
    return {
      fortuneLines,
      factsEnd,
      vw: innerWidth,
      vh: innerHeight,
      box: box(menu),
      tray: box(document.querySelector("[data-hud-stack]")),
      under,
      bottomRoom: parseFloat(getComputedStyle(menu).borderBottomWidth),
      bottomRoomColour: getComputedStyle(menu).borderBottomColor === getComputedStyle(menu).backgroundColor,
      radius: getComputedStyle(menu).borderTopLeftRadius,
      stripBottom: strip ? strip.getBoundingClientRect().bottom : null,
      heading: menu.querySelector('[data-testid="menu-seat"]')?.textContent ?? null,
      hint: hint?.textContent ?? null,
      hintAfterLedger: !!hint && ledger.nextElementSibling === hint,
      hintsInDocument: document.querySelectorAll('[data-testid="hidden-point-hint"]').length,
      buttons: [...menu.querySelectorAll("button")].map((b) => ({ name: b.getAttribute("aria-label") ?? b.textContent.trim(), w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height })),
      focus: document.activeElement && menu.contains(document.activeElement) ? (document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim()) : null,
      outside: [...atRest, ...scrolledEnd],
      contentOutside: [...contentAtRest, ...contentScrolledEnd],
      sheetOverflowX: [menu, scroller].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.scrollWidth}>${el.clientWidth}`)[0] ?? null,
      docOverflowX: document.documentElement.scrollWidth > innerWidth + 1 ? `${document.documentElement.scrollWidth}>${innerWidth}` : null,
    };
  }, insets);

const focusedTrigger = (page) => page.evaluate(() => document.activeElement?.dataset.menuTrigger ?? null);

try {
  for (const { width, height, insets } of sizes) {
    const phone = insets !== null;
    const upright = height > width;
    const tag = `${width}x${height}`;
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: phone, isMobile: phone, deviceScaleFactor: 1, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
    if (phone) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
    await page.addInitScript(() => localStorage.setItem("emberisle-name", "Jarrod"));
    await page.goto(url);
    await page.waitForFunction(() => !!window.__emberisle);
    await crafted(page);
    // Skip tips stands in the tip, not beside the seats (#3342), so the first-game tips never move them.
    assert.equal(await page.locator("header [data-coach-skip-slot]").count(), 0, `${tag}: no Skip tips in the header`);
    await page.waitForTimeout(500);
    const menu = page.getByTestId("player-menu");

    assert.equal(await page.getByTestId("hidden-point-hint").count(), 0, `${tag}: no reminder on the rail or strip`);
    await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-seats.png` });

    // Opens a seat's menu from its card and checks what every menu shares; returns the measure.
    const open = async (id, label) => {
      const closed = await seatBoxes(page);
      await page.locator(`[data-menu-trigger="${id}"]`).click();
      await menu.waitFor();
      await page.waitForTimeout(250);
      const m = await measure(page, insets);
      // The desktop rail stays an accordion in this build (its popover was not part of the owner's answers).
      if (phone) assert.deepEqual(await seatBoxes(page), closed, `${tag} ${label}: opening the sheet moves no seat`);
      assert.equal(m.hint, HINT, `${tag} ${label}: the reminder is in the menu`);
      assert.ok(m.hintAfterLedger, `${tag} ${label}: the reminder is the ledger's last line`);
      assert.equal(m.hintsInDocument, 1, `${tag} ${label}: one reminder on screen`);
      assert.deepEqual(m.buttons.filter((b) => b.h < 44), [], `${tag} ${label}: every row is at least 44 px`);
      assert.deepEqual(m.buttons.filter((b) => b.w < 44 || b.h < 44), [], `${tag} ${label}: every control is at least 44x44 px`);
      assert.equal(m.sheetOverflowX, null, `${tag} ${label}: sheet has no horizontal overflow (${m.sheetOverflowX})`);
      assert.equal(m.docOverflowX, null, `${tag} ${label}: document has no horizontal overflow (${m.docOverflowX})`);
      if (phone) {
        // #3428: upright the sheet has the tray's edges, and those are pinned here too: 12 px above the bottom and 16 px from the
        // sides, or the inset where it is larger, and 720 px wide at most, in the middle.
        const side = [Math.max(16, insets.left), m.vw - Math.max(16, insets.right)], spare = Math.max(0, side[1] - side[0] - 720) / 2;
        const edges = { l: side[0] + spare, r: side[1] - spare, b: m.vh - Math.max(12, insets.bottom) };
        assert.ok(Math.abs(m.box.b - (upright ? edges.b : m.vh)) <= 0.5 && (!upright || Math.abs(m.box.b - m.tray.b) <= 0.5), `${tag} ${label}: the sheet rests on the bottom edge, upright the tray's ${JSON.stringify([m.box, m.tray, edges])}`);
        assert.equal(m.radius, "22px", `${tag} ${label}: 22 px top corners`);
        assert.ok(m.bottomRoom >= (upright ? 16 : Math.max(16, insets.bottom)) && m.bottomRoomColour && (!upright || m.box.b <= m.vh - insets.bottom), `${tag} ${label}: the sheet's bottom room ${m.bottomRoom} px, in the sheet's colour, clears the home bar`);
        assert.deepEqual(m.outside, [], `${tag} ${label}: every control inside the safe area`);
        assert.deepEqual(m.contentOutside, [], `${tag} ${label}: all sheet content inside the safe area`);
        assert.ok(m.box.t >= insets.top - 0.5, `${tag} ${label}: sheet top ${m.box.t} clears top inset ${insets.top}`);
        const close = m.buttons.find((b) => b.name === "Close");
        assert.ok(close && close.w >= 44 && close.h >= 44, `${tag} ${label}: a 44 px Close ${JSON.stringify(close)}`);
        assert.ok(m.heading?.includes(await page.evaluate((id) => window.__emberisle.getState().state.players.find((p) => p.id === id).name, id)), `${tag} ${label}: the sheet names the seat`);
        if (upright) {
          assert.ok(m.box.l === edges.l && m.box.r === edges.r && m.tray.l === edges.l && m.tray.r === edges.r, `${tag} ${label}: the sheet has the tray's left and right edges ${JSON.stringify([m.box, m.tray, edges])}`);
          assert.ok(m.box.t >= m.stripBottom + 7.5 && m.under >= 0 && m.under <= 1, `${tag} ${label}: the sheet's top edge ${m.box.t} is 8 px or more under the seats, which end at ${m.stripBottom}, and the sheet is no taller than what is in it (${m.under} px over)`);
          // Half the screen still bounds every card but these, which the design lets grow past it.
          const tall = tag === "320x568" || (label === "own seat online" && tag !== "820x1180") || (label === "own seat" && ["390x844", "375x812", "466x678"].includes(tag)) || (label === "opponent online" && ["375x812", "466x678"].includes(tag));
          if (!tall)
          assert.ok(m.box.t >= m.vh / 2, `${tag} ${label}: the sheet's top edge ${m.box.t} is in the bottom half of ${m.vh}`);
        } else {
          // #2195: 320 px, or the room left of the screen's middle when that is less (667x375, 568x320).
          const edge = Math.max(12, insets.left);
          assert.ok(m.box.l >= insets.left && Math.abs(m.box.l - edge) <= 0.5 && Math.abs(m.box.w - Math.min(320, m.vw / 2 - edge)) <= 0.5, `${tag} ${label}: 320 px (or the left half's room) at the left safe edge ${JSON.stringify(m.box)}`);
          assert.ok(m.box.t >= m.stripBottom && m.box.r <= m.vw / 2, `${tag} ${label}: below the strip, in the left half ${JSON.stringify(m.box)}`);
          assert.ok(m.box.r <= m.vw - insets.right + 0.5, `${tag} ${label}: sheet right ${m.box.r} clears right inset ${insets.right}`);
          assert.ok(m.box.h <= m.vh * 0.7 + 0.5, `${tag} ${label}: at most 70 dvh tall`);
        }
      } else {
        assert.equal(m.heading, null, `${tag} ${label}: the rail menu has no heading`);
        assert.equal(m.buttons.some((b) => b.name === "Close"), false, `${tag} ${label}: the rail menu has no Close`);
      }
      if (id === "p0") {
        // The sheet only: the 190 px desktop rail menu has no room for a pair on one line.
        assert.ok(m.fortuneLines, `${tag} ${label}: the own seat lists "Your fortunes"`);
        assert.equal(m.fortuneLines.text, "wayfarer ×1 · points ×1", `${tag} ${label}: the fortunes read in full`);
        if (phone) assert.deepEqual(m.fortuneLines.firsts.filter((c) => c === "×"), [], `${tag} ${label}: no line of "Your fortunes" starts with a count (${m.fortuneLines.firsts.join("")})`);
      }
      return m;
    };
    const shut = async (how, id, label) => {
      if (how === "Escape") await page.keyboard.press("Escape");
      else if (how === "Close") await menu.getByRole("button", { name: "Close" }).click();
      else if (how === "card") {
        // #3428: the sheet's backdrop lies over the card, so the press lands on the backdrop there.
        const card = await page.locator(`[data-menu-trigger="${id}"]`).boundingBox();
        await page.mouse.click(card.x + card.width / 2, card.y + card.height / 2);
      }
      else {
        // A tap on the island above the sheet and clear of the seats and the header.
        const at = await page.evaluate(() => ({ x: innerWidth > innerHeight ? innerWidth * 0.75 : innerWidth / 2, y: innerHeight * 0.3 }));
        await page.mouse.click(at.x, at.y);
      }
      await menu.waitFor({ state: "detached" });
      if (how !== "outside") assert.equal(await focusedTrigger(page), id, `${tag} ${label}: ${how} hands focus back to the card`);
    };

    // Own seat on its main turn: the bank trade row is the first row and takes focus.
    const own = await open("p0", "own seat");
    assert.equal(own.focus, "Trade…", `${tag} own seat: focus on the first row`);
    await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-own.png` });
    if (tag === "430x932") {
      const fits = await menu.evaluate((el) => ({ room: el.firstElementChild.scrollHeight - el.firstElementChild.clientHeight, shade: !!el.querySelector('[data-testid="menu-more"]') }));
      assert.deepEqual(fits, { room: 0, shade: false }, `${tag} own seat: a card that fits has no shade`);
    }
    if (phone) {
      await page.keyboard.press("Shift+Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Close", `${tag} own seat: Shift+Tab from the first row reaches Close`);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.textContent.trim()), "Trade…", `${tag} own seat: Tab from Close comes back to the first row`);
    }
    await shut("Escape", "p0", "own seat");

    // #2225: all five kinds, one of them bought this turn. " (1 new)" may wrap, the facts values keep the ledger's right edge,
    // and no line of the value starts with "×" or "·".
    if (tag === "568x320") {
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.players[0].hidden = { knight: 1, road: 2, plenty: 2, monopoly: 2, vp: 5 };
        st.players[0].boughtThisTurn = { knight: 1, road: 0, plenty: 0, monopoly: 0, vp: 0 };
        g.setState({ state: st });
      });
      await page.locator('[data-menu-trigger="p0"]').click();
      await menu.waitFor();
      await page.waitForTimeout(250);
      const five = await measure(page, insets);
      assert.ok(five.fortuneLines.text.includes("(1 new)"), `${tag} five kinds: one pair is new (${five.fortuneLines.text})`);
      assert.deepEqual(five.fortuneLines.firsts.filter((c) => c === "×" || c === "·"), [], `${tag} five kinds: no line starts with "×" or "·" (${five.fortuneLines.firsts.join("")})`);
      assert.ok(Math.abs(five.factsEnd.facts - five.factsEnd.ledger) <= 1, `${tag} five kinds: facts values end at the ledger's right edge ${JSON.stringify(five.factsEnd)}`);
      assert.equal(five.sheetOverflowX, null, `${tag} five kinds: no horizontal overflow`);
      await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-five-kinds.png` });
      await shut("Escape", "p0", "five kinds");
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.players[0].hidden = { knight: 1, road: 0, plenty: 0, monopoly: 0, vp: 1 };
        st.players[0].boughtThisTurn = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
        g.setState({ state: st });
      });
    }

    // #2235: the 190 px rail menu at 1280x720 with all five kinds and one "(1 new)": each pair stays whole, no line of the value
    // starts with "×", "·" or "new)", and the value stays inside its column.
    if (tag === "1280x720") {
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.players[0].hidden = { knight: 1, road: 2, plenty: 2, monopoly: 2, vp: 5 };
        st.players[0].boughtThisTurn = { knight: 1, road: 0, plenty: 0, monopoly: 0, vp: 0 };
        g.setState({ state: st });
      });
      await page.locator('[data-menu-trigger="p0"]').click();
      await menu.waitFor();
      await page.waitForTimeout(250);
      const rail = await page.evaluate(() => {
        const menuEl = document.querySelector('[data-testid="player-menu"]');
        const dd = [...menuEl.querySelectorAll('[data-testid="menu-facts"] dt')].find((dt) => dt.textContent === "Your fortunes").nextElementSibling;
        const starts = [];
        const walk = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT);
        for (let node; (node = walk.nextNode()); ) {
          for (let i = 0; i < node.length; i++) {
            if (node.data[i] === " ") continue;
            const r = document.createRange();
            r.setStart(node, i);
            r.setEnd(node, i + 1);
            const top = Math.round(r.getBoundingClientRect().top);
            if (r.getBoundingClientRect().height && !starts.some((l) => Math.abs(l.top - top) < 4)) starts.push({ top, word: node.data.slice(i, i + 4) });
          }
        }
        const ddBox = dd.getBoundingClientRect(), menuBox = menuEl.getBoundingClientRect();
        let right = 0;
        for (const span of dd.querySelectorAll("span")) right = Math.max(right, span.getBoundingClientRect().right);
        return { text: dd.textContent, starts: starts.map((l) => l.word), menuW: menuBox.width, ddRight: ddBox.right, contentRight: right, scrollW: dd.scrollWidth, clientW: dd.clientWidth };
      });
      assert.ok(rail.text.includes("(1 new)"), `${tag} five kinds: one pair is new (${rail.text})`);
      assert.ok(rail.menuW <= 192, `${tag} five kinds: the rail menu stays 190 px wide (${rail.menuW})`);
      assert.deepEqual(rail.starts.filter((w) => /^[×·]|^new\)/.test(w)), [], `${tag} five kinds: no line starts with "×", "·" or "new)" (${rail.starts.join(" | ")})`);
      assert.ok(rail.contentRight <= rail.ddRight + 0.5 && rail.scrollW <= rail.clientW, `${tag} five kinds: the value stays inside its column ${JSON.stringify(rail)}`);
      await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-five-kinds.png` });
      await shut("Escape", "p0", "five kinds");
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.players[0].hidden = { knight: 1, road: 0, plenty: 0, monopoly: 0, vp: 1 };
        st.players[0].boughtThisTurn = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
        g.setState({ state: st });
      });
    }

    if (FULL_SIZES.includes(tag)) {
      const seated = JSON.stringify(await seatBoxes(page));
      const hold = (hidden) => page.evaluate((hidden) => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.players[0].hidden = hidden;
        g.setState({ state: st });
      }, hidden);
      // Read as the sheet opened: nothing here may scroll it first.
      const rest = () => page.evaluate(() => {
        const menu = document.querySelector('[data-testid="player-menu"]'), scroller = menu.querySelector('[data-testid="menu-scroll"]');
        const top = scroller.getBoundingClientRect().top, end = Math.min(innerHeight, top + scroller.clientHeight);
        const inView = (el) => { const b = el.getBoundingClientRect(); return b.height > 0 && b.top >= top - 0.5 && b.bottom <= end + 0.5; };
        const active = document.activeElement;
        return {
          scrollTop: scroller.scrollTop,
          room: scroller.scrollHeight - scroller.clientHeight,
          name: inView(menu.querySelector('[data-testid="menu-seat"]')),
          close: inView(menu.querySelector("[data-menu-close]")),
          focus: menu.contains(active) ? (active.getAttribute("aria-label") ?? active.textContent.trim()) : null,
          focusInView: menu.contains(active) && inView(active),
          shade: (() => {
            const el = menu.querySelector('[data-testid="menu-more"]');
            if (!el) return null;
            const b = el.getBoundingClientRect();
            return { foot: Math.abs(b.bottom - end) <= 0.5, h: b.height, taps: document.elementFromPoint(b.left + b.width / 2, b.bottom - 4) === el };
          })(),
          sideways: scroller.scrollWidth - scroller.clientWidth,
        };
      });
      const shaded = (r) => r.shade && r.shade.foot && r.shade.h >= 16 && !r.shade.taps;
      // To the end of the scroll, then two frames for the shade to go.
      const toEnd = () => menu.getByTestId("menu-scroll").evaluate((el) => new Promise((done) => {
        el.scrollTop = el.scrollHeight;
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)));
      }));
      if (tag === "466x678") {
        await hold({ knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 });
        const at = `${tag} no fortunes`;
        await page.locator('[data-menu-trigger="p0"]').tap();
        await menu.waitFor();
        await page.waitForTimeout(250);
        const r = await rest();
        await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-no-fortunes.png` });
        assert.ok(r.name && r.close && r.scrollTop === 0, `${at}: opens on the name and Close ${JSON.stringify(r)}`);
        // #3428: upright the sheet may grow to 8 px under the seats, so the whole card shows at once.
        assert.ok(r.focus === "Trade…" && r.focusInView && r.room === 0, `${at}: Trade… shows with no scroll ${JSON.stringify(r)}`);
        assert.ok(!r.shade, `${at}: nothing is below, so there is no shade ${JSON.stringify(r)}`);
        await toEnd();
        const e = await rest();
        assert.ok(e.focusInView && !e.shade, `${at}: no shade once Trade… is in view ${JSON.stringify(e)}`);
        await shut("Escape", "p0", "no fortunes");
        console.log(`ok ${at}: the whole card shows, Trade… included, with no shade`);
      }
      await hold({ knight: 1, road: 1, plenty: 1, monopoly: 1, vp: 1 });
      for (const text of [100, 200]) {
        const at = `${tag} ${text}% text full card`;
        // #3428: upright at 100% text even this card shows whole; sideways and at 200% it is taller than its room.
        const whole = upright && text === 100;
        await page.evaluate((text) => { document.documentElement.style.fontSize = `${text}%`; }, text);
        await page.locator('[data-menu-trigger="p0"]').tap();
        await menu.waitFor();
        await page.waitForTimeout(250);
        const r = await rest();
        await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-full-${text}.png` });
        assert.ok(whole ? r.room === 0 : r.room > 0, `${at}: the card is ${whole ? "whole" : "taller than its cap"} ${JSON.stringify(r)}`);
        assert.ok(r.name && r.close, `${at}: opens with the name and Close in view ${JSON.stringify(r)}`);
        assert.equal(r.scrollTop, 0, `${at}: opens unscrolled`);
        assert.equal(r.focus, "Trade…", `${at}: focus on the first row`);
        assert.ok(whole ? !r.shade : shaded(r), `${at}: the shade says ${whole ? "nothing" : "there is more"} below ${JSON.stringify(r)}`);
        assert.ok(r.sideways <= 1, `${at}: the card does not scroll sideways (${r.sideways})`);
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Tab");
        const tabbed = await rest();
        assert.ok(tabbed.focus === "Trade…" && tabbed.focusInView, `${at}: Tab from Close scrolls the first row into view ${JSON.stringify(tabbed)}`);
        await toEnd();
        const bottom = await rest();
        assert.ok(bottom.room === r.room && !bottom.shade, `${at}: no shade at the end of the scroll ${JSON.stringify(bottom)}`);
        await shut("Escape", "p0", "full card");
        console.log(`ok ${at}: opens on the name and Close (${r.room} px more to scroll); Tab reaches Trade… in view`);
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
      await hold({ knight: 1, road: 0, plenty: 0, monopoly: 0, vp: 1 });
      // The seats lay out again at 100% text; the next check compares their boxes.
      await page.waitForFunction((was) => JSON.stringify([...document.querySelectorAll('[data-testid^="rail-p"], [data-testid^="seat-p"]')].map((el) => {
        const b = el.getBoundingClientRect();
        return `${el.dataset.testid}:${b.x},${b.y},${b.width},${b.height}`;
      })) === was, seated, { timeout: 5000 });
    }

    // An opponent offline has no rows: on a phone Close takes focus.
    const opponent = await open("p2", "opponent");
    assert.equal(opponent.focus, phone ? "Close" : null, `${tag} opponent: focus on open`);
    await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-opponent.png` });
    await shut(phone ? "Close" : "Escape", "p2", "opponent");
    await open("p1", "long name");
    await shut("card", "p1", "long name");
    await open("p3", "empty seat");
    await shut("outside", "p3", "empty seat");

    // A watcher: no seat actions, only Close on a phone.
    await page.evaluate(() => window.__emberisle.setState({ spectator: true }));
    const watcher = await open("p1", "watcher");
    assert.deepEqual(watcher.buttons.map((b) => b.name), phone ? ["Close"] : [], `${tag} watcher: no seat actions`);
    await shut("Escape", "p1", "watcher");
    await page.evaluate(() => window.__emberisle.setState({ spectator: false }));

    // Online (no connection, nothing is pressed): every trade route is still in its menu, in reach.
    await page.evaluate(() => window.__emberisle.setState({ mode: "online" }));
    // Wait on the store reading online and the seats' layout holding still for 30 frames (online mode re-lays them out), 10 s at most.
    await page.waitForFunction(
      () => {
        if (window.__emberisle.getState().mode !== "online") return false;
        const now = [...document.querySelectorAll('[data-testid^="rail-p"], [data-testid^="seat-p"]')].map((el) => JSON.stringify(el.getBoundingClientRect())).join("|");
        const held = window.__seatsHeld;
        window.__seatsHeld = { now, frames: held && held.now === now ? held.frames + 1 : 0 };
        return now !== "" && window.__seatsHeld.frames >= 30;
      },
      null,
      { timeout: 10000, polling: "raf" },
    );
    const ownOnline = await open("p0", "own seat online");
    for (const row of ["Trade…", "Open chat"]) assert.ok(ownOnline.buttons.some((b) => b.name === row), `${tag}: "${row}" on the own seat online`);
    await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-own-online.png` });
    await shut("Escape", "p0", "own seat online");
    const oppOnline = await open("p2", "opponent online");
    for (const row of ["Trade…", "Mention @Mira"]) assert.ok(oppOnline.buttons.some((b) => b.name === row), `${tag}: "${row}" on an opponent online`);
    await shut("Escape", "p2", "opponent online");

    if (TEXT_SIZES.includes(tag)) {
      // p1 takes a name of the 16 characters the game allows.
      await page.evaluate(() => {
        const g = window.__emberisle, st = structuredClone(g.getState().state);
        st.players[1].name = "Bartholomew Long";
        g.setState({ state: st, mode: "ai" });
      });
      for (const text of [100, 150, 200]) {
        await page.evaluate((text) => { document.documentElement.style.fontSize = `${text}%`; }, text);
        // p0 has the rows, p1 the long name.
        for (const id of ["p0", "p1"]) {
          const at = `${tag} ${text}% text ${id}`;
          await page.locator(`[data-menu-trigger="${id}"]`).evaluate((el) => el.click());
          await menu.waitFor();
          await page.waitForTimeout(250);
          const n = await page.evaluate((insets) => {
            const menu = document.querySelector('[data-testid="player-menu"]'), scroller = menu.querySelector('[data-testid="menu-scroll"]');
            const name = menu.querySelector('[data-testid="menu-seat"]').lastElementChild;
            const close = menu.querySelector("[data-menu-close]");
            const safe = { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom };
            const inside = (el) => {
              const b = el.getBoundingClientRect(), m = menu.getBoundingClientRect();
              const t = Math.max(safe.t, m.top + menu.clientTop), end = Math.min(safe.b, m.top + menu.clientTop + menu.clientHeight);
              return b.left >= safe.l - 0.5 && b.right <= safe.r + 0.5 && b.top >= t - 0.5 && b.bottom <= end + 0.5;
            };
            scroller.scrollTop = 0;
            const nb = name.getBoundingClientRect(), cb = close.getBoundingClientRect();
            const out = {
              name: name.textContent,
              cut: name.scrollWidth > name.clientWidth || name.scrollHeight > name.clientHeight ? `${name.clientWidth}x${name.clientHeight} of ${name.scrollWidth}x${name.scrollHeight}` : null,
              nameInside: inside(name),
              boxes: [nb, cb, menu.getBoundingClientRect()].map((b) => [b.left, b.top, b.right, b.bottom].map(Math.round)),
              closeInside: inside(close),
              close: [cb.width, cb.height],
              sameLine: nb.top < cb.bottom && nb.bottom > cb.top,
              unreachable: [...menu.querySelectorAll("button:not([data-menu-close])")].filter((b) => { b.scrollIntoView({ block: "nearest" }); return !inside(b); }).map((b) => b.textContent.trim()),
              overflowX: scroller.scrollWidth > scroller.clientWidth + 1 ? `${scroller.scrollWidth}>${scroller.clientWidth}` : null,
            };
            scroller.scrollTop = 0;
            return out;
          }, insets);
          assert.equal(n.cut, null, `${at}: the name "${n.name}" is whole (${n.cut})`);
          assert.ok(n.nameInside, `${at}: the name is in view ${JSON.stringify(n.boxes)}`);
          assert.ok(n.closeInside && n.close[0] >= 44 && n.close[1] >= 44, `${at}: Close on screen and at least 44x44 ${JSON.stringify(n.close)}`);
          assert.deepEqual(n.unreachable, [], `${at}: every row can be scrolled to`);
          assert.equal(n.overflowX, null, `${at}: no horizontal overflow`);
          if (text === 100) assert.ok(n.sameLine, `${at}: the name stays on Close's line`);
          if (id === "p0") await page.screenshot({ path: `test-results/seat-menu-sheet-${tag}-text-${text}.png` });
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "detached" });
        }
        console.log(`ok ${tag} ${text}% text: name whole, Close >= 44 px on screen, every row in reach`);
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }

    console.log(`ok ${tag}${phone ? ` (insets ${JSON.stringify(insets)})` : ""}: no reminder on the seats; reminder last in every ledger; ${phone ? `no seat moves; sheet ${JSON.stringify(own.box)} own, ${JSON.stringify(ownOnline.box)} online, inside the safe area, rows and Close >= 44 px` : "rail menu unchanged"}; focus, Escape, Close, tap outside and the card work; watcher has no actions; all four trade routes`);
    await context.close();
  }
  assert.deepEqual(errors, [], "page errors");
  console.log("seat-menu-sheet-prove: all passed");
} finally {
  await browser.close();
  await vite.close();
}
