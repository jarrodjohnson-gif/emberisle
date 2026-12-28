// #2167: on the title, every Game options select stays inside the card at 100%, 150% and 200% of the root size.
// At 320x568 and 375x667, Game options open: each select ends at or before the card's right edge and the screen's, the select's row and the
// Game options panel have no horizontal scroll (the card's own header and colour row are other issues), the select is still 44 px tall, and it fills its whole row, so a tap on the name or the icon opens it too (#3491).
// Run: npm run options-select-fit-prove. Port from VITE_PORT, default any free port.
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const vite = await createServer({ server: { host: "127.0.0.1", port: Number(process.env.VITE_PORT) || 0, strictPort: !!process.env.VITE_PORT }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const failures = [], errors = [];
try {
  // #2650: the Duo, the SE-class sideways phone and their safe areas (each size runs once per scale).
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  for (const [width, height, insets] of [[320, 568], [375, 667], [890, 626, { ...none, bottom: 20 }], [626, 890, { ...none, bottom: 20 }], [678, 466, { ...none, top: 44, bottom: 20 }], [466, 678, { ...none, right: 44, bottom: 20 }], [568, 320, none]]) {
    for (const scale of [1, 1.5, 2]) {
      const tag = `${width}x${height}@${scale * 100}%`;
      const context = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: "reduce" });
      const page = await context.newPage();
      if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
      page.on("pageerror", (e) => errors.push(`${tag}: ${e.message}`));
      await page.goto(url);
      await page.getByRole("button", { name: "Host a table", exact: true }).waitFor();
      await page.evaluate((s) => { document.documentElement.style.fontSize = 16 * s + "px"; }, scale);
      await page.locator('[data-testid="wayfarer-setup"] > summary').click();
      await page.getByLabel("Online number tokens", { exact: true }).waitFor();
      const rows = await page.evaluate(() => {
        const out = [];
        for (const sel of document.querySelectorAll('[data-testid="wayfarer-setup"] select')) {
          sel.scrollIntoView({ block: "center" });
          for (let a = sel.parentElement; a; a = a.parentElement) a.scrollLeft = 0;
          const r = sel.getBoundingClientRect();
          let card = sel.parentElement;
          while (card && !(getComputedStyle(card).overflowY !== "visible" && card.scrollWidth >= 0 && card.getBoundingClientRect().width > r.width + 40)) card = card.parentElement;
          card ??= document.documentElement;
          const c = card.getBoundingClientRect();
          out.push({ name: sel.getAttribute("aria-label"), right: Math.round(r.right * 10) / 10, width: r.width, height: r.height, rowWidth: sel.closest("label").getBoundingClientRect().width, panelWidth: sel.closest("details").clientWidth, cardRight: c.right, cardOverflow: Math.max(sel.closest("label").scrollWidth - sel.closest("label").clientWidth, sel.closest("details").scrollWidth - sel.closest("details").clientWidth), innerWidth });
        }
        return out;
      });
      assert.ok(rows.length >= 4, `${tag}: Seats, number tokens, fog and wayfarer selects all found: ${JSON.stringify(rows)}`);
      for (const r of rows) {
        const ok = r.right <= r.cardRight + 0.5 && r.right <= r.innerWidth && r.cardOverflow <= 1 && r.height >= 44 && r.width >= 128 && Math.abs(r.width - r.rowWidth) <= 0.5 && Math.abs(r.width - r.panelWidth) <= 0.5;
        console.log(`${ok ? "ok  " : "FAIL"} ${tag} ${r.name}: right ${r.right}, card right ${r.cardRight}, width ${r.width}, height ${r.height}, card overflow ${r.cardOverflow}`);
        if (!ok) failures.push(`${tag} ${r.name}`);
      }
      // #3491: in every row the name keeps one line, clear of the choice drawn in the select, and the choice is not cut off. With the
      // keyboard on the select, the icon, name and chevrons still show.
      for (const row of await page.locator(".option-row").all()) {
        const t = await row.evaluate((el) => {
          const sel = el.querySelector("select"), name = [...el.children].find((n) => n.tagName === "SPAN");
          const range = document.createRange();
          range.selectNodeContents(name);
          const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size, n = range.getBoundingClientRect(), s = sel.getBoundingClientRect();
          const css = getComputedStyle(sel), pen = document.createElement("canvas").getContext("2d");
          pen.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
          const wide = Math.max(...[...sel.options].map((o) => pen.measureText(o.text).width)), inner = s.width - parseFloat(css.paddingRight) - parseFloat(css.paddingLeft);
          const below = s.top + parseFloat(css.paddingTop) - n.bottom, beside = s.right - parseFloat(css.paddingRight) - wide - n.right;
          return { name: sel.getAttribute("aria-label"), lines, below: Math.round(below), beside: Math.round(beside), room: Math.round(inner - wide) };
        });
        const clear = t.lines === 1 && (t.below >= -1 || t.beside >= 4) && t.room >= 0;
        await row.locator("select").evaluate((el) => { el.scrollIntoView({ block: "center" }); el.focus({ focusVisible: true }); });
        const over = await row.evaluate((el) => {
          const z = (n) => Number(getComputedStyle(n).zIndex) || 0, sel = el.querySelector("select");
          return sel.matches(":focus-visible") && [...el.children].filter((n) => n !== sel).every((n) => getComputedStyle(n).position !== "static" && z(n) >= z(sel) && sel.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        console.log(`${clear && over ? "ok  " : "FAIL"} ${tag} ${t.name}: name on ${t.lines} line, choice ${t.below} px below or ${t.beside} px beside it, ${t.room} px to spare, name over a focused select ${over}`);
        if (!clear || !over) failures.push(`${tag} ${t.name} text`);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  await vite.close();
}
assert.equal(errors.length, 0, `page errors: ${errors.join(" | ")}`);
assert.equal(failures.length, 0, `${failures.length} selects out of the card: ${failures.join(", ")}`);
console.log("options-select-fit-prove: PASS");
