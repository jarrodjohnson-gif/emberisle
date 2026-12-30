// #2242 and #2711 (890x626, 678x466 and 568x320 with insets): the title card's header row and colour row stay inside the card at 100%, 150% and 200% of the root size.
// At 320x568, 375x667 and 440x956, Your seat open: the card has no horizontal scroll, the Table sounds button and every colour
// swatch end inside the card's padding, and each swatch keeps its full 44 px (scaled) size. Every swatch row holds four or two,
// never a lone swatch. When the header wraps, Table sounds still ends on the card's inner edge. Sideways the card is two columns: Table sounds ends on the left column's inner edge. At 100% the header and the
// colours are still one row each, as before. Game options stays closed in the first pass: its selects are #2167's proof (options-select-fit-prove).
// #2493 with #1352: sideways and upright, at 100%, 150% and 200%, a signed-in chip sits below Back and sound, Join stays whole, and Tab follows the reading order.
// docs/design/calm-screens.md: the front page's How to play and sound row lines up with Play, at every size and text size.
// Run: npm run title-card-fit-prove. Port from VITE_PORT, default any free port.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 0, strictPort: !!process.env.VITE_PORT }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const failures = [], errors = [];
try {
  // #2711: the sideways sizes, with the safe-area insets the Duo and the sideways phone get (568x320 has none, as on the SE).
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const SIZES = [[320, 568], [375, 667], [440, 956],
    [890, 626, { ...none, bottom: 20 }], [678, 466, { ...none, top: 44, bottom: 20 }], [568, 320],
    [626, 890, { ...none, bottom: 20 }], [466, 678, { ...none, right: 44, bottom: 20 }]];  // #2702: the Duo upright
  for (const [width, height, insets] of SIZES) {
    for (const scale of [1, 1.5, 2]) {
      const tag = `${width}x${height}@${scale * 100}%`;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const page = await context.newPage();
      if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
      page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
      await page.goto(url);
      await page.getByRole("button", { name: "Host a table", exact: true }).waitFor();
      await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + "px"; }, scale);
      await page.locator(".seat-settings > summary").click();
      await page.getByRole("radiogroup", { name: "Your color" }).waitFor();
      const m = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="title-card"]');
        const c = card.getBoundingClientRect();
        const inner = c.right - parseFloat(getComputedStyle(card).paddingRight);
        const box = (el) => el.getBoundingClientRect();
        const back = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Back");
        const sound = box(card.querySelector('[data-testid="sound-toggle"]'));
        const swatches = [...card.querySelectorAll('[aria-label="Your color"] [role="radio"]')].map((b) => ({ name: b.getAttribute("aria-label"), r: box(b) }));
        // #2711: sideways the card is two columns (a grid), and the header row is the left column.
        const columns = getComputedStyle(card).display === "grid";
        return {
          columns, headerRight: box(back.parentElement).right,
          scroll: card.scrollWidth, client: card.clientWidth, inner,
          backTop: box(back).top, sound: { top: sound.top, right: sound.right },
          swatches: swatches.map((s) => ({ name: s.name, right: s.r.right, top: s.r.top, width: s.r.width })),
          rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        };
      });
      const check = (ok, what) => {
        console.log(`${ok ? "ok  " : "FAIL"} ${tag} ${what}`);
        if (!ok) failures.push(`${tag} ${what}`);
      };
      check(m.scroll <= m.client, `card scrollWidth ${m.scroll} <= clientWidth ${m.client}`);
      check(m.sound.right <= m.inner + 0.5, `Table sounds ends at ${m.sound.right}, card inner edge ${m.inner}`);
      assert.ok(m.swatches.length >= 4, `${tag}: colour swatches found: ${JSON.stringify(m.swatches)}`);
      for (const s of m.swatches) {
        check(s.right <= m.inner + 0.5 && Math.abs(s.width - 2.75 * m.rem) < 0.5, `${s.name} swatch ends at ${s.right}, width ${s.width}`);
      }
      const rows = Object.values(Object.groupBy(m.swatches, (s) => Math.round(s.top))).map((r) => r.length);
      check(rows.every((n) => n === 4 || n === 2), `swatch rows of ${rows.join(" + ")}`);
      if (m.columns) {
        check(Math.abs(m.sound.right - m.headerRight) <= 0.5, `two columns: Table sounds on the left column's inner edge: ${m.sound.right} vs ${m.headerRight}`);
        check(m.headerRight < m.inner, `two columns: the header row is the left column, ends at ${m.headerRight}, card inner edge ${m.inner}`);
      } else
      check(Math.abs(m.sound.right - m.inner) < 0.5, `Table sounds on the inner edge${Math.abs(m.sound.top - m.backTop) < 1 ? "" : " (header wrapped)"}: ${m.sound.right} vs ${m.inner}`);
      if (scale === 1) {
        check(Math.abs(m.sound.top - m.backTop) < 1, `100%: Table sounds on Back's row (top ${m.sound.top} vs ${m.backTop})`);
        check(m.swatches.every((s) => s.top === m.swatches[0].top), "100%: colours in one row");
      }
      await context.close();
    }
  }
  // #2873: sideways, the seat panel, Game options and an open-table list never widen the left column, so the choices stay on the card.
  for (const [width, height, insets] of [[568, 320], [667, 375], [678, 466, { ...none, top: 44, bottom: 20 }]]) {
    for (const scale of [1, 1.5, 2]) {
      const tag = `${width}x${height}@${scale * 100}% options open`;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      const page = await context.newPage();
      if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
      page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
      await page.goto(url);
      await page.getByRole("button", { name: "Host a table", exact: true }).waitFor();
      await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + "px"; }, scale);
      await page.locator(".seat-settings > summary").click();
      await page.getByRole("radiogroup", { name: "Your color" }).waitFor();
      await page.locator('[data-testid="wayfarer-setup"] > summary').click();
      await page.locator('[data-testid="wayfarer-setup"] select').first().waitFor();
      // No host here, so no list loads: stand in one long unbroken table name, as its truncated line is.
      await page.evaluate(() => {
        const list = document.createElement("div");
        list.dataset.testid = "open-tables";
        list.innerHTML = '<p class="truncate text-sm">A very long open table name that never wraps at all</p>';
        document.querySelector(".title-split").append(list);
      });
      const m = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="title-card"]');
        // The card's own edge, not its padding's: at 568x320 and 200% Join runs 5 px into the padding, as on main before #2549.
        const right = Math.max(...[...card.querySelectorAll(".title-choices button, .title-choices input")].map((el) => el.getBoundingClientRect().right));
        return { scroll: card.scrollWidth, client: card.clientWidth, right, edge: card.getBoundingClientRect().right };
      });
      assert.ok(m.scroll <= m.client, `${tag}: card scrollWidth ${m.scroll} <= clientWidth ${m.client}`);
      assert.ok(m.right <= m.edge, `${tag}: choices end at ${m.right}, card edge ${m.edge}`);
      console.log(`ok   ${tag} no sideways overflow`);
      await context.close();
    }
  }
  // #2493 with #1352: at 100%, 150% and 200% text, a signed-in chip (each of its three states) sits below Back and Table
  // sounds, never over them; Join ends inside the joined Code box; and Tab runs from the chip through the footer in the order
  // the eye reads it (each next control on the same line to the right, or on a lower line).
  for (const [width, height] of [[568, 320], [667, 375], [844, 390], [390, 844]]) {
    for (const scale of [1, 1.5, 2]) {
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`${width}x${height}@${scale * 100}% chip: ${e.message}`));
      await page.goto(url);
      await page.getByRole("button", { name: "Host a table", exact: true }).waitFor();
      await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + "px"; }, scale);
      for (const [state, chip] of [
        ["signed in", { displayName: "Ember", color: "#2d6ee8", pinMustChange: false, offline: false }],
        ["temporary PIN", { displayName: "Coral Reef", color: "#2d6ee8", pinMustChange: true, offline: false }],
        ["offline", { displayName: "Coral Reef Ranger", color: "#2d6ee8", pinMustChange: false, offline: true }],
      ]) {
        const tag = `${width}x${height}@${scale * 100}% ${state} chip`;
        await page.evaluate((chip) => window.__emberisle.setState({ profileChip: chip }), chip);
        await page.getByTestId("profile-chip").waitFor();
        const m = await page.evaluate(() => {
          const card = document.querySelector('[data-testid="title-card"]');
          const back = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Back").getBoundingClientRect();
          const sound = card.querySelector('[data-testid="sound-toggle"]').getBoundingClientRect();
          const chip = card.querySelector('[data-testid="profile-chip"]').getBoundingClientRect();
          const join = card.querySelector(".title-join > button").getBoundingClientRect();
          const box = card.querySelector(".title-join").getBoundingClientRect();
          return { gap: chip.top - Math.max(back.bottom, sound.bottom), join: join.right, box: box.right, scroll: card.scrollWidth, client: card.clientWidth };
        });
        assert.ok(m.gap >= -0.5, `${tag}: the chip starts ${m.gap.toFixed(1)} px below Back and Table sounds, want 0 or more`);
        assert.ok(m.join <= m.box + 0.5, `${tag}: Join ends at ${m.join}, inside its joined box at ${m.box}`);
        assert.ok(m.scroll <= m.client, `${tag}: card scrollWidth ${m.scroll} <= clientWidth ${m.client}`);
        await page.getByTestId("profile-chip").focus();
        const stops = [];
        for (let i = 0; i < 3; i++) {
          stops.push(await page.evaluate(() => {
            // Focus can scroll the card, so positions are taken in the card's content, not the viewport.
            const el = document.activeElement, r = el.getBoundingClientRect(), y = document.querySelector('[data-testid="title-card"]').scrollTop;
            return { name: (el.getAttribute("aria-label") ?? el.textContent).trim().slice(0, 24), left: r.left, top: r.top + y, bottom: r.bottom + y };
          }));
          await page.keyboard.press("Tab");
        }
        for (let i = 1; i < stops.length; i++) {
          const [a, b] = [stops[i - 1], stops[i]];
          assert.ok(b.top >= a.bottom - 0.5 || (Math.abs(b.top - a.top) <= 0.5 && b.left > a.left), `${tag}: Tab goes from ${a.name} to ${b.name}, against the reading order`);
        }
        console.log(`ok   ${tag} below the header, Join whole, Tab ${stops.map((s) => s.name).join(" > ")}`);
      }
      await context.close();
    }
  }
  // docs/design/calm-screens.md: the front page's quiet row. The book starts on Play's left edge and the speaker ends on its right
  // edge, both buttons keep 44 px and at least 8 px between them, and nothing leaves the card. The iPhone sizes, the Duo and a desktop.
  for (const [width, height] of [[320, 568], [390, 844], [440, 956], [568, 320], [844, 390], [626, 890], [890, 626], [1440, 900]]) {
    for (const scale of [1, 1.5, 2]) {
      const tag = `${width}x${height}@${scale * 100}% front`;
      const touch = width < 1000;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
      await page.addInitScript(() => { window.__emberisleSkipIntro = "front"; });
      await page.goto(url);
      await page.getByTestId("front-play").waitFor();
      await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + "px"; }, scale);
      const m = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="title-card"]');
        const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height }; };
        const how = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "How to play");
        const sound = card.querySelector('[data-testid="sound-toggle"]');
        // The wordmark is 56 px at every size, and a wide fallback serif draws it past this card's padding (264 px in 240 at 320x568,
        // on main too). Its box is clipped here, so the card's scroll width is about everything else.
        card.querySelector(".title-wordmark").style.overflow = "clip";
        return {
          play: box(card.querySelector('[data-testid="front-play"]')), how: box(how), sound: box(sound),
          book: how.querySelector("svg") && box(how.querySelector("svg")), speaker: box(sound.querySelector("svg")),
          card: box(card), scroll: card.scrollWidth, client: card.clientWidth,
          cut: [how, sound].filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent.trim() || "Table sounds"),
        };
      });
      const check = (ok, what) => {
        console.log(`${ok ? "ok  " : "FAIL"} ${tag} ${what}`);
        if (!ok) failures.push(`${tag} ${what}`);
      };
      check(m.book && Math.abs(m.book.left - m.play.left) <= 1, `the book starts at ${m.book?.left}, Play at ${m.play.left}`);
      check(Math.abs(m.speaker.right - m.play.right) <= 1, `the speaker ends at ${m.speaker.right}, Play at ${m.play.right}`);
      check([m.how, m.sound].every((b) => b.width >= 44 && b.height >= 44), `How to play ${m.how.width}x${m.how.height} and Table sounds ${m.sound.width}x${m.sound.height}, want 44 or more`);
      check(m.sound.left - m.how.right >= 8, `${m.sound.left - m.how.right} px between the two buttons, want 8 or more`);
      check(m.how.left >= m.card.left && m.sound.right <= m.card.right && m.scroll <= m.client, `both buttons on the card, scrollWidth ${m.scroll} <= ${m.client}`);
      check(!m.cut.length, `each button holds its own words and icon${m.cut.length ? `: ${m.cut.join(", ")} runs out` : ""}`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  await vite.close();
}
assert.equal(errors.length, 0, `page errors: ${errors.join(" | ")}`);
assert.equal(failures.length, 0, `${failures.length} checks failed: ${failures.join(", ")}`);
console.log("title-card-fit-prove: PASS");
