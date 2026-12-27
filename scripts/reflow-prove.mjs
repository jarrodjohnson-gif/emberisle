// #383: WCAG 1.4.4 / 1.4.10 reflow. At 640x360 (a 1280x720 window at 200 % zoom), at 320x568 and on an 844x390 touch phone (#421):
// - the title's "Emberisle" wordmark starts on screen, the Join button is fully on screen, no title button runs past the right
//   edge, and the page has no horizontal scroll;
// - in hotseat `main` with every fortune kind held, the bottom HUD stack starts below the header (landscape: header + 8 px)
//   or the seat strip (portrait), and at least 120 px of the island between them stays uncovered and takes the pointer;
//   where the stack is a left column (a sideways phone, #422), that room is beside it, at least 120 px each way.
// - #402: while the stack has content below the fold a static "more below" cue shows (it takes no pointer events), it is gone
//   once the stack is scrolled to the end, and it never shows at 1280x720 where nothing overflows.
// - #420: at 390x844 (touch) the four-seat strip stays 44 px and no seat name is cut off: under 100 px a cell
//   shows a short form, the roll-off die only during the roll-off and the points after it, never both side by side.
//   Two seats whose three letters match ("Ember", "Emberly") still read differently.
// - #520: online, four seats, at 844x390 (touch, landscape notch): the strip is inside the header beside Open chat,
//   and each shown seat name is whole. Hotseat draws no ChatControls, so this case is its own page.
// - #419: on that touch screen an armed Path's banner ends "tap Path again to cancel", and a second tap restores it.
// Zero console errors. Run: npm run reflow-prove
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8100;
const BOARD_MIN = 120;
const VIEWPORTS = [
  { width: 640, height: 360 },
  { width: 320, height: 568 },
  { width: 1280, height: 720 },
  // Phone landscape (#421): the title must not run past the top edge.
  { width: 844, height: 390, touch: true },
  // Phone portrait, four seats in the strip (#420, #419).
  { width: 390, height: 844, touch: true, strip: true },
  // #2748: the Duo (inner 890x626 / 626x890, outer 678x466 / 466x678) and the SE-class sideways phone (568x320, no notch),
  // each with the safe-area insets hud-safe-area-prove uses. The checks below also keep the HUD inside those insets.
  { width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 626, height: 890, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 568, height: 320, touch: true, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
];

const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const failures = [];
const check = (ok, what, data) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what} ${JSON.stringify(data)}`);
  if (!ok) failures.push(what);
};
let code = 0;
try {
  for (const viewport of VIEWPORTS) {
    const tag = `${viewport.width}x${viewport.height}`;
    const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height }, hasTouch: !!viewport.touch, isMobile: !!viewport.touch });
    if (viewport.insets) await (await page.context().newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: viewport.insets });
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);

    const join = page.getByRole("button", { name: "Join", exact: true });
    await join.waitFor();
    // Before anything scrolls (#421): Play's subtitle renders (#444 cut the hotseat one), and on phone landscape the whole
    // card is on screen: wordmark and every button inside the viewport.
    const fold = await page.evaluate(() => {
      const card = document.querySelector('[data-testid="title-card"]');
      const out = [...card.querySelectorAll("p, h1, button, input")].filter((el) => {
        if (!el.checkVisibility()) return false;
        const r = el.getBoundingClientRect();
        return r.top < 0 || r.left < 0 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5;
      }).map((el) => (el.textContent.trim() || el.getAttribute("aria-label") || el.tagName).slice(0, 24));
      return { out, subtitles: [...card.querySelectorAll("p")].map((p) => p.textContent).filter((s) => /^Code for private tables$/.test(s)) };
    });
    check(fold.subtitles.length === 1, `${tag} title: the code helper renders`, fold.subtitles);
    if (viewport.touch) check(fold.out.length === 0, `${tag} title: wordmark and buttons inside the viewport`, fold.out);
    await join.scrollIntoViewIfNeeded();
    const title = await page.evaluate(() => {
      const r = (el) => el.getBoundingClientRect();
      const card = document.querySelector('[data-testid="title-card"]');
      const join = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Join");
      const j = r(join);
      const c = r(card);
      const over = [...card.querySelectorAll("button")]
        .filter((b) => r(b).right > innerWidth + 0.5 || r(b).left < -0.5)
        .map((b) => `${b.textContent.trim() || b.getAttribute("aria-label")} ${Math.round(r(b).left)}..${Math.round(r(b).right)}`);
      return {
        join: [j.left, j.top, j.right, j.bottom].map(Math.round),
        // Fully visible: inside the viewport and inside the card's own scroll box.
        joinVisible: j.left >= 0 && j.top >= 0 && j.right <= innerWidth && j.bottom <= innerHeight &&
          j.left >= c.left && j.top >= c.top && j.right <= c.right && j.bottom <= c.bottom,
        over,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth,
      };
    });
    check(title.joinVisible, `${tag} title: Join fully visible`, title.join);
    check(title.over.length === 0, `${tag} title: no button past the right edge`, title.over);
    check(title.scrollWidth <= title.innerWidth, `${tag} title: no horizontal scroll`, { scrollWidth: title.scrollWidth });
    if (viewport.insets) check(title.join[0] >= viewport.insets.left && title.join[2] <= viewport.width - viewport.insets.right && title.join[1] >= viewport.insets.top, `${tag} title: Join inside the safe area`, { insets: viewport.insets, join: title.join });

    await page.evaluate(() => window.__emberisle.getState().startHotseat(4));
    await page.waitForFunction(() => window.__emberisle?.getState().state);
    // #420: read every portrait strip cell: the name actually drawn (not the screen-reader copy), whether it is cut off, die and points.
    const strip = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-testid="seat-strip"]');
        if (!el) return null;
        const shown = (x) => !!x && x.getClientRects().length > 0 && getComputedStyle(x).position !== "absolute";
        return {
          h: el.getBoundingClientRect().height,
          cells: [...el.querySelectorAll('[data-testid^="seat-p"]')].map((cell) => {
            const name = [...cell.querySelectorAll('[data-testid="seat-name"]')].find(shown);
            const row = name?.parentElement;
            return {
              w: Math.round(cell.getBoundingClientRect().width),
              name: name?.textContent ?? null,
              cut: !name || name.scrollWidth > name.clientWidth || row.scrollWidth > row.clientWidth,
              die: shown(cell.querySelector('[data-testid="rolloff-die"]')),
              vp: shown(cell.querySelector('[data-testid="seat-vp"]')),
            };
          }),
        };
      });
    const checkStrip = (s, phase) => {
      const narrow = s.cells.filter((c) => c.w < 100);
      check(s.h === 44 && s.cells.length === 4 && s.cells.every((c) => !c.cut), `${tag} strip (${phase}): 44 px, four cells, no name cut off`, s);
      if (narrow.length) {
        check(narrow.every((c) => (phase === "rollOff" ? c.die && !c.vp : !c.die && c.vp)), `${tag} strip (${phase}): under 100 px, ${phase === "rollOff" ? "die without points" : "points without die"}`, narrow);
      }
    };
    if (viewport.strip) {
      await page.getByTestId("seat-strip").waitFor();
      checkStrip(await strip(), "rollOff");
    }
    await page.evaluate(() => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      const me = st.players[0];
      st.phase = "main";
      st.current = me.id;
      st.playedCard = false;
      st.dice = [3, 4];
      st.log.push("Rolled 3 and 4.", "Pine gains 1 timber.", "Moss gains 1 grain.");
      me.resources = { timber: 4, clay: 4, wool: 4, grain: 4, ore: 4 };
      me.hidden = { knight: 1, road: 1, plenty: 1, monopoly: 1, vp: 1 };
      me.boughtThisTurn = { knight: 0, road: 0, plenty: 0, monopoly: 0, vp: 0 };
      // An outpost of the seat's own, so Path has an edge to lay and arms (a build with no spot refuses, build-ready-prove).
      st.vertices.find((v) => v.hexes.length === 3).building = { playerId: me.id, kind: "outpost" };
      st.seq += 1;
      // Fixture, not a product change: an error line (a real stack row, as after a refused build) is added because the
      // build row got a line shorter with its 44 px tiles (build-ready-prove), and the 640x360 and 844x390 checks below
      // need the column to overflow to test the "more below" cue.
      g.setState({ state: st, banner: "Rolled 3 and 4: 7.", buildMode: "none", pendingSteal: null, error: "The bank is short of ore. ".repeat(16) });
    });
    await page.getByRole("button", { name: "End turn" }).waitFor();
    await page.getByTestId("fortunes-button").waitFor();
    // #3016: on an upright phone the error line floats above the tray, so there it is no stack row. A plain row of the same
    // kind takes its place in the fixture, so the "more below" cue is still tested at 320x568.
    await page.evaluate(() => {
      const stack = document.querySelector("[data-hud-stack].hud-steady");
      if (!stack) return;
      const row = document.createElement("p");
      row.textContent = "The bank is short of ore. ".repeat(16);
      stack.prepend(row);
    });
    // The island canvas is lazy-loaded and can mount after the HUD; the evaluate below reads all three.
    await page.locator("canvas").first().waitFor();
    await page.locator("header > .pointer-events-auto").waitFor();
    await page.getByTestId("turn-banner").waitFor();
    const hud = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = (el) => el.getBoundingClientRect();
      const header = r(document.querySelector("header > .pointer-events-auto"));
      const strip = document.querySelector('[data-testid="seat-strip"]');
      const portraitStrip = strip && !strip.closest("header") ? r(strip) : null;
      const stack = r(document.querySelector("[data-hud-stack]"));
      const canvas = r(document.querySelector("canvas"));
      const chrome = portraitStrip ? portraitStrip.bottom : header.bottom;
      // #422: on a sideways phone the stack is a left column, and the island's room is beside it, not above it.
      const column = stack.width < innerWidth / 2;
      const gapTop = Math.max(canvas.top, chrome);
      const gapBottom = column ? canvas.bottom : Math.min(canvas.bottom, stack.top);
      const gapLeft = column ? stack.right : canvas.left;
      const midY = (gapTop + gapBottom) / 2;
      // Sample across the gap: the island must take the pointer there, not a HUD panel.
      const xs = [0.25, 0.5, 0.75].map((f) => Math.round(gapLeft + (canvas.right - gapLeft) * f));
      const hits = gapBottom > gapTop ? xs.map((x) => document.elementFromPoint(x, midY)?.tagName ?? null) : [];
      return {
        headerBottom: Math.round(header.bottom),
        stripBottom: portraitStrip ? Math.round(portraitStrip.bottom) : null,
        stackTop: Math.round(stack.top),
        stackBottom: Math.round(stack.bottom),
        column,
        uncovered: Math.round(Math.min(gapBottom - gapTop, canvas.right - gapLeft)),
        hits,
        scrollWidth: document.documentElement.scrollWidth,
        // #2748: the HUD pieces' own edges, for the safe-area check below.
        box: { stack: [stack.left, stack.top, stack.right, stack.bottom], header: [header.left, header.top, header.right, header.bottom] },
      };
    });
    if (viewport.strip) {
      checkStrip(await strip(), "main");
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        st.players[0].name = "Ember";
        st.players[1].name = "Emberly";
        st.seq += 1;
        g.setState({ state: st });
      });
      await page.waitForFunction(() => document.querySelector('[data-testid="seat-strip"] [data-testid="seat-name"][aria-hidden]')?.textContent !== "Emb");
      const twins = await strip();
      const shown = twins.cells.map((c) => c.name);
      check(new Set(shown).size === 4 && twins.cells.every((c) => !c.cut), `${tag} strip: "Ember" and "Emberly" read differently`, shown);
      const path = page.getByRole("button", { name: "Path", exact: true });
      const bannerIs = (t) => page.waitForFunction((t) => document.querySelector('[data-testid="turn-banner"]')?.textContent === t, t, { timeout: 5000 }).then(() => true, () => false);
      // #1539: Path is a row in the Build list; armed, the action row is Cancel alone, so the banner only says what to pick.
      await page.getByTestId("build-open").tap();
      await path.tap();
      const armed = `Place a path`;
      check(await bannerIs(armed) && (await page.getByTestId("build-cancel").isVisible()), `${tag} armed Path on touch: banner says what to pick, Cancel is how to cancel`, await page.getByTestId("turn-banner").textContent());
      await page.getByTestId("build-cancel").tap();
      check(await bannerIs(`Your turn`), `${tag} Cancel: banner back to the main line`, await page.getByTestId("turn-banner").textContent());
    }
    const floor = hud.stripBottom ?? hud.headerBottom + 8;
    check(hud.stackTop >= floor, `${tag} hud: bottom stack starts below the ${hud.stripBottom ? "seat strip" : "header + 8 px"}`, hud);
    check(hud.uncovered >= BOARD_MIN && hud.hits.length > 0 && hud.hits.every((t) => t === "CANVAS"), `${tag} hud: >= ${BOARD_MIN} px of island uncovered and pointer-reachable`, { uncovered: hud.uncovered, hits: hud.hits });
    check(hud.scrollWidth <= viewport.width, `${tag} hud: no horizontal scroll`, { scrollWidth: hud.scrollWidth });
    if (viewport.insets) {
      // #2748: insets only matter if something reads them. The bottom stack stays out of the left, right and bottom insets,
      // and the header's own box starts below the top inset.
      const { top, right, bottom, left } = viewport.insets;
      const [sl, , sr, sb] = hud.box.stack;
      const [, ht] = hud.box.header;
      check(sl >= left - 0.5 && sr <= viewport.width - right + 0.5 && sb <= viewport.height - bottom + 0.5, `${tag} hud: bottom stack inside the safe area`, { insets: viewport.insets, stack: hud.box.stack.map(Math.round) });
      check(ht >= top - 0.5, `${tag} hud: header starts below the top inset`, { top, header: hud.box.header.map(Math.round) });
    }
    await page.screenshot({ path: `test-results/reflow-${tag}.png` });
    // #402: the cue tracks overflow. The scroller is the stack's `overflow-y-auto` element.
    const stackState = () =>
      page.evaluate(() => {
        const sc = document.querySelector("[data-hud-stack]");
        const cue = document.querySelector('[data-testid="hud-more-below"]');
        return {
          overflow: sc.scrollHeight - sc.scrollTop - sc.clientHeight > 1,
          cue: !!cue,
          cuePointer: cue ? getComputedStyle(cue).pointerEvents : null,
        };
      });
    const before = await stackState();
    if (viewport.height <= 568) check(before.overflow, `${tag} hud: stack overflows (End turn below the fold)`, before);
    if (viewport.height === 720) check(!before.overflow && !before.cue, `${tag} hud: no overflow, no cue`, before);
    if (before.overflow) {
      await page.waitForSelector('[data-testid="hud-more-below"]', { timeout: 10_000 });
      check((await stackState()).cuePointer === "none", `${tag} hud: cue takes no pointer events`, await stackState());
    }
    // The capped stack scrolls, so the last action in it must still be reachable and on top once scrolled to.
    const endTurn = page.getByRole("button", { name: "End turn" });
    await endTurn.scrollIntoViewIfNeeded();
    const reach = await endTurn.evaluate((b) => {
      const r = b.getBoundingClientRect();
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), onTop: b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) };
    });
    check(reach.onTop && reach.bottom <= viewport.height, `${tag} hud: End turn reachable by scrolling the stack`, reach);
    if (before.overflow) {
      await page.evaluate(() => {
        const sc = document.querySelector("[data-hud-stack]");
        sc.scrollTop = sc.scrollHeight;
      });
      await page.waitForSelector('[data-testid="hud-more-below"]', { state: "detached", timeout: 10_000 });
      check(!(await stackState()).cue, `${tag} hud: cue gone once scrolled to the bottom`, await stackState());
    }
    await page.close();
  }

  // #520: online, not hotseat. ChatControls mounts only when mode is online, in the landscape header beside the strip.
  {
    const tag = "844x390 online";
    const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
    page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${tag}: ${String(e)}`));
    page.on("response", (r) => r.status() >= 400 && errors.push(`${tag}: ${r.status()} ${r.url()}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__emberisle);
    await page.evaluate(async () => {
      const { createGame } = await import("/src/lib/game/board.ts");
      const st = createGame({ seed: 520, humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }, { name: "Moss" }], bots: 0 });
      st.phase = "main";
      st.current = "p0";
      st.dice = [3, 4];
      st.rollOff = null;
      window.__emberisle.setState({ screen: "play", mode: "online", code: "RFLO", seatId: "s0", localId: "p0", spectator: false, chatOpen: false, state: st });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 47, bottom: 21, left: 47 } });
    await page.getByRole("button", { name: "Open chat", exact: true }).waitFor({ timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);
    const lay = await page.evaluate(() => {
      const shown = (x) => !!x && x.getClientRects().length > 0 && getComputedStyle(x).position !== "absolute";
      const header = document.querySelector("header");
      const strip = document.querySelector('[data-testid="seat-strip"]');
      const chat = document.querySelector('button[aria-label="Open chat"]');
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      };
      const round = (a) => a && { left: Math.round(a.left), top: Math.round(a.top), right: Math.round(a.right), bottom: Math.round(a.bottom) };
      const names = strip ? [...strip.querySelectorAll('[data-testid^="seat-p"]')].map((cell) => {
        const name = [...cell.querySelectorAll('[data-testid="seat-name"]')].find(shown);
        const row = name?.parentElement;
        return { name: name?.textContent ?? null, cut: !name || name.scrollWidth > name.clientWidth || row.scrollWidth > row.clientWidth };
      }) : [];
      const h = header ? box(header) : null;
      const s = strip ? box(strip) : null;
      const c = chat ? box(chat) : null;
      const inside = (a, b) => !!a && !!b && a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5 && a.left >= b.left - 0.5 && a.right <= b.right + 0.5;
      return {
        coarse: matchMedia("(pointer: coarse)").matches,
        vw: innerWidth,
        vh: innerHeight,
        mode: window.__emberisle.getState().mode,
        seats: window.__emberisle.getState().state?.players?.length ?? 0,
        inHeader: !!(header && strip && header.contains(strip) && chat && header.contains(chat)),
        stripInside: inside(s, h),
        chatInside: inside(c, h),
        beside: !!(s && c && s.right <= c.left + 0.5 && c.left - s.right <= 12 && s.top < c.bottom && s.bottom > c.top),
        header: round(h),
        strip: round(s),
        chat: round(c),
        names,
      };
    });
    check(lay.mode === "online" && lay.seats === 4 && lay.coarse && lay.vw === 844 && lay.vh === 390, `${tag}: four-seat touch phone`, { mode: lay.mode, seats: lay.seats, coarse: lay.coarse, vw: lay.vw, vh: lay.vh });
    check(lay.inHeader && lay.stripInside && lay.chatInside && lay.beside, `${tag}: seat strip is inside the header, beside Open chat`, { header: lay.header, strip: lay.strip, chat: lay.chat });
    check(lay.names.length === 4 && lay.names.every((n) => n.name && !n.cut), `${tag}: four seat names next to ChatControls, none cut off`, lay.names);
    await page.screenshot({ path: "test-results/reflow-844x390-online.png" });
    await page.close();
  }

  check(errors.length === 0, "zero console errors", errors);
  if (failures.length) throw new Error(`${failures.length} check(s) failed`);
  console.log("reflow-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
