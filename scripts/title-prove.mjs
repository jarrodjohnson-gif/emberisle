// #444: the title asks one question (docs/design/polish.md). At desktop, short-desktop, phone portrait and three short
// landscape sizes (incl. 667x375 and 640x360 from the #433 review):
// - exactly one primary button, and it is Play; Host a table and Join are the only other filled buttons;
// - no eyebrow, no tagline, no uppercase text on the card;
// - every element on the card sits inside the viewport and inside the card's own clip box, so nothing needs the card's
//   scroll at first paint (the colour dots were clipped at 667x375);
// - in portrait the card takes at most 60 % of the height;
// - Watch shows only once the field holds four characters, and a polite live region says "Watch available" then (#454).
// #2089: a view with `insets` (Emulation.setSafeAreaInsetsOverride) keeps the Play page's title card, and every visible
// button, link and field on it, inside that safe rect.
// #2109: at 640x360, 568x320 and 667x375 with side insets, Code under Host a table keeps an 8 px row gap.
// #1352: at 1280x720, 1280x500, 390x844 and 844x390, a signed-in profile's chip (name and colour, a temporary PIN, offline)
// is at least 44 px, sits inside the card and the viewport with its words whole, and leaves the card without a scroll.
// Zero console errors. Run: npm run title-prove
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8106;
const VIEWS = [
  { width: 1280, height: 720 },
  { width: 1280, height: 500 },
  { width: 640, height: 360 },
  // #2109: short landscape. Code wraps under Host a table.
  { width: 568, height: 320, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 844, height: 390, touch: true },
  { width: 667, height: 375, touch: true },
  // #2089: side insets. Top is 0 where the notch is not on that edge.
  { width: 667, height: 375, touch: true, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  { width: 466, height: 678, touch: true, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
  { width: 678, height: 466, touch: true, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 890, height: 626, touch: true, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 852, height: 393, touch: true, insets: { top: 0, right: 59, bottom: 21, left: 59 } },
  { width: 874, height: 402, touch: true, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
];

mkdirSync("test-results", { recursive: true });
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
let code = 0;
try {
  for (const v of VIEWS) {
    const tag = `${v.width}x${v.height}${v.touch ? " touch" : ""}${v.insets ? ` safe L${v.insets.left} R${v.insets.right} T${v.insets.top} B${v.insets.bottom}` : ""}`;
    const ctx = await browser.newContext({ viewport: { width: v.width, height: v.height }, ...(v.touch ? { isMobile: true, hasTouch: true } : {}) });
    const page = await ctx.newPage();
    // One failed size is reported, then the rest still run, so every safe rect shows up in the same pass.
    try {
      if (v.insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: v.insets });
      const errors = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      // Four characters in the field start the colour peek, which dials the rules host; no host runs here, so accept the
      // socket and say nothing back.
      await page.routeWebSocket(/:8787\//, () => {});
      await page.goto(`http://127.0.0.1:${PORT}/`);
      await page.getByRole("button", { name: "Play with bots", exact: true }).waitFor();

      if (v.insets) {
        const miss = await page.evaluate((insets) => {
          const el = document.querySelector('[data-testid="title-card"]');
          const c = el.getBoundingClientRect();
          const box = { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom };
          const outside = (r) => r.left < box.l - 0.5 || r.top < box.t - 0.5 || r.right > box.r + 0.5 || r.bottom > box.b + 0.5;
          const miss = [];
          if (outside(c)) miss.push(`card ${Math.round(c.left)},${Math.round(c.top)}-${Math.round(c.right)},${Math.round(c.bottom)} safe ${box.l},${box.t}-${box.r},${box.b}`);
          for (const n of el.querySelectorAll("button, a, input")) {
            if (!n.checkVisibility()) continue;
            const r = n.getBoundingClientRect();
            if (r.width < 1 || r.height < 1 || !outside(r)) continue;
            miss.push((n.getAttribute("aria-label") || n.textContent.trim() || n.tagName).slice(0, 24));
          }
          return miss;
        }, v.insets);
        assert.deepEqual(miss, [], `${tag}: outside the safe rect (${miss.join("; ")})`);
        console.log(`ok   ${tag}: title card and controls inside the safe rect`);
      }

      const card = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="title-card"]');
        const c = el.getBoundingClientRect();
        const fg = getComputedStyle(document.documentElement).getPropertyValue("--color-fg").trim();
        const probe = document.createElement("div");
        probe.style.backgroundColor = fg;
        document.body.append(probe);
        const fgRgb = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const buttons = [...el.querySelectorAll("button:not([role=radio])")];
        const filled = buttons.filter((b) => !/rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(b).backgroundColor));
        const out = [...el.querySelectorAll("h1, p, button, input")]
          .filter((n) => {
            if (!n.checkVisibility()) return false;
            const r = n.getBoundingClientRect();
            return r.top < Math.max(0, c.top) - 0.5 || r.left < Math.max(0, c.left) - 0.5 ||
              r.bottom > Math.min(innerHeight, c.bottom) + 0.5 || r.right > Math.min(innerWidth, c.right) + 0.5;
          })
          .map((n) => (n.textContent.trim() || n.getAttribute("aria-label") || n.tagName).slice(0, 24));
        const host = buttons.find((b) => b.textContent.trim() === "Host a table");
        const hostBox = host.getBoundingClientRect();
        const hostText = document.createRange();
        hostText.selectNodeContents(host);
        const textBox = hostText.getBoundingClientRect();
        return {
          hostFits: host.scrollWidth <= host.clientWidth && textBox.left >= hostBox.left && textBox.right <= hostBox.right,
          primary: buttons.filter((b) => getComputedStyle(b).backgroundColor === fgRgb).map((b) => b.textContent.trim()),
          filled: filled.map((b) => b.textContent.trim()),
          uppercase: [...el.querySelectorAll("*")].filter((n) => getComputedStyle(n).textTransform === "uppercase").length,
          texts: [...el.querySelectorAll("p")].map((p) => p.textContent.trim()),
          out,
          scroll: el.scrollHeight - el.clientHeight,
          heightShare: c.height / innerHeight,
        };
      });
      assert.deepEqual(card.primary, ["Play with bots"], `${tag}: the one primary`);
      assert.deepEqual([...card.filled].sort(), ["Host a table", "Join", "Pass and play", "Play with bots"], `${tag}: filled buttons`);
      assert.ok(card.hostFits, `${tag}: Host a table label is not clipped`);
      assert.equal(card.uppercase, 0, `${tag}: uppercase text on the card`);
      assert.ok(!card.texts.some((t) => /living island|Claim hexes/.test(t)), `${tag}: eyebrow or tagline still there: ${card.texts}`);
      assert.deepEqual(card.texts, ["Code for private tables", ""], `${tag}: the card's only paragraphs are the two for screen readers, the code's help and the empty live region`);
      assert.deepEqual(card.out, [], `${tag}: outside the viewport or the card's clip box`);
      assert.ok(card.scroll <= 1, `${tag}: the card scrolls ${card.scroll} px at first paint`);
      if (v.touch && v.height > v.width) assert.ok(card.heightShare <= 0.6, `${tag}: portrait card is ${Math.round(card.heightShare * 100)} % tall`);

      // The optional ghost may mount after the first-paint snapshot; check its loaded state too.
      await page.getByTestId("open-mode-toggle").waitFor();
      const loaded = await page.evaluate(() => {
        const el = document.querySelector('[data-testid="title-card"]');
        const c = el.getBoundingClientRect();
        const buttons = [...el.querySelectorAll("button:not([role=radio])")];
        const filled = buttons.filter(b => !/rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(b).backgroundColor)).map(b => b.textContent.trim());
        const toggle = el.querySelector('[data-testid="open-mode-toggle"]');
        const r = toggle.getBoundingClientRect();
        return { filled, background: getComputedStyle(toggle).backgroundColor, width: r.width, height: r.height,
          inside: r.top >= Math.max(0, c.top) - 0.5 && r.left >= Math.max(0, c.left) - 0.5 &&
            r.bottom <= Math.min(innerHeight, c.bottom) + 0.5 && r.right <= Math.min(innerWidth, c.right) + 0.5 };
      });
      assert.deepEqual([...loaded.filled].sort(), ["Host a table", "Join", "Pass and play", "Play with bots"], `${tag}: loaded title filled buttons`);
      assert.match(loaded.background, /rgba\(0, 0, 0, 0\)|transparent/, `${tag}: Open table remains a transparent ghost`);
      assert.ok(loaded.width >= 44 && loaded.height >= 44, `${tag}: loaded Open table target is 44px`);
      assert.ok(loaded.inside, `${tag}: loaded Open table is inside the card and viewport`);

      // #1352: the signed-in chip, in each of its three states, at the four sizes the issue names.
      if (!v.insets && ["1280x720", "1280x500", "390x844", "844x390"].includes(`${v.width}x${v.height}`)) {
        const guestHeight = await page.evaluate(() => document.querySelector('[data-testid="title-card"]').getBoundingClientRect().height);
        for (const [state, chip, words] of [
          ["signed in", { displayName: "Ember", color: "#2d6ee8", pinMustChange: false, offline: false }, "Ember"],
          ["temporary PIN", { displayName: "Coral Reef", color: "#2d6ee8", pinMustChange: true, offline: false }, "Coral Reef: Change your PIN"],
          ["offline", { displayName: "Coral Reef Ranger", color: "#2d6ee8", pinMustChange: false, offline: true }, "Coral Reef Ranger: Offline. You can still play as a guest."],
        ]) {
          await page.evaluate((chip) => window.__emberisle.setState({ profileChip: chip }), chip);
          const box = await page.evaluate(() => {
            const card = document.querySelector('[data-testid="title-card"]'), c = card.getBoundingClientRect();
            const el = document.querySelector('[data-testid="profile-chip"]'), r = el.getBoundingClientRect();
            const t = el.querySelector("span.min-w-0"), tr = t.getBoundingClientRect();
            return {
              card: c.height, w: r.width, h: r.height, words: t.textContent, seat: !!card.querySelector("details.seat-settings"), scroll: card.scrollHeight - card.clientHeight,
              label: el.getAttribute("aria-label"), wide: el.scrollWidth > el.clientWidth + 0.5 || t.scrollWidth > t.clientWidth + 0.5,
              inside: r.top >= Math.max(0, c.top) - 0.5 && r.left >= Math.max(0, c.left) - 0.5 && r.bottom <= Math.min(innerHeight, c.bottom) + 0.5 && r.right <= Math.min(innerWidth, c.right) + 0.5 && tr.right <= r.right + 0.5,
            };
          });
          assert.ok(box.w >= 44 && box.h >= 44, `${tag}: ${state} chip is ${box.w}x${box.h}`);
          assert.equal(box.words, words, `${tag}: ${state} chip words`);
          assert.ok(box.label.endsWith("Open Profile.") && !box.label.includes(".."), `${tag}: ${state} chip name ${box.label}`);
          assert.ok(!box.label.includes(". ."), `${tag}: ${state} chip name has no doubled full stop`);
          assert.ok(!box.seat && !box.wide && box.inside, `${tag}: ${state} chip replaces Your seat, whole and inside the card and viewport`);
          if (state != "offline") assert.ok(Math.abs(box.card - guestHeight) <= 1, `${tag}: ${state} chip changes the card height from ${guestHeight} to ${box.card}`);
          assert.ok(box.scroll <= 1, `${tag}: ${state} chip leaves the card scrolling ${box.scroll} px`);
        }
        await page.evaluate(() => window.__emberisle.setState({ profileChip: null }));
        assert.equal(await page.locator("details.seat-settings").count(), 1, `${tag}: no chip, Your seat is back`);
        console.log(`ok   ${tag}: profile chip fits in its three states`);
      }

      // #2493 (replaces the #2109 block; old/new table in the PR): the joined Code row sits 8 px under the Pass and
      // play / Host a table row at every size, #code-help is the field's visually hidden description, and the card keeps
      // the height measured for option B.
      const row = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="title-card"]');
        const host = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Host a table");
        const code = document.querySelector('input[aria-label="Join code"]');
        const help = document.getElementById("code-help");
        const button = host.getBoundingClientRect();
        const hostBox = host.parentElement.getBoundingClientRect();
        const formBox = code.parentElement.getBoundingClientRect();
        const field = code.getBoundingClientRect();
        const helpBox = help.getBoundingClientRect();
        const wrap = host.parentElement.parentElement;
        const pass = [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Pass and play").getBoundingClientRect();
        const back = [...card.querySelectorAll("button")].find((b) => b.textContent.trim() === "Back").getBoundingClientRect();
        return {
          rowGap: getComputedStyle(wrap).rowGap,
          buttonGap: field.top - button.bottom,
          pair: [pass.height, hostBox.height, Math.abs(pass.top - hostBox.top) < 0.5 || pass.bottom <= hostBox.top],
          pairTop: [pass.top, hostBox.top],
          back: [back.width, back.height],
          mark: card.querySelector("h1")?.textContent,
          gap: formBox.top - hostBox.bottom,
          helpHidden: helpBox.width <= 1 && helpBox.height <= 1 && code.getAttribute("aria-describedby") === "code-help",
          cardHeight: card.getBoundingClientRect().height,
        };
      });
      const below = row.buttonGap > 0.5;
      const shown = Math.abs(row.buttonGap - Math.round(row.buttonGap)) < 0.05 ? String(Math.round(row.buttonGap)) : row.buttonGap.toFixed(1);
      const gapShown = Number.isInteger(Math.round(row.gap * 10) / 10) ? String(Math.round(row.gap)) : row.gap.toFixed(1);
      assert.ok(Math.abs(row.pair[0] - row.pair[1]) <= 0.5 && row.pair[2], `${tag}: Pass and play ${row.pair[0]} px and Host a table ${row.pair[1]} px share a height and a row, or stack`);
      assert.ok(row.back[0] >= 44 && row.back[1] >= 44, `${tag}: the chevron Back is ${row.back.join("x")}, want 44x44`);
      assert.equal(row.mark, "Emberisle", `${tag}: the Play page carries the Emberisle wordmark`);
      assert.ok(row.helpHidden, `${tag}: code-help is the Code field's visually hidden description`);
      assert.ok(Math.abs(row.gap - 8) <= 0.5, `${tag}: Code row is ${gapShown} px under Host a table, want 8`);
      // #2109's checks, kept: Code sits on a row of its own below Host a table, with an 8 px row gap in the pair.
      assert.ok(below, `${tag}: Code sits beside Host a table`);
      assert.equal(row.rowGap, "8px", `${tag}: row gap is ${row.rowGap}, want 8px`);
      assert.ok(Math.abs(row.buttonGap - 8) <= 0.5 || Math.abs(row.buttonGap - 9) <= 0.5, `${tag}: Code is ${shown} px under Host a table`);
      const besideView = !v.insets && ((v.width === 390 && v.height === 844) || (v.width === 844 && v.height === 390) || (v.width === 667 && v.height === 375) || (v.width === 1280 && v.height === 720));
      if (besideView) {
        // When the system font is too wide for both labels on one line, the pair stacks (one 48 px row and an 8 px gap
        // more): the upright card grows by 56 px, and the wide card takes its height from the right column, 244 px.
        const stacked = !(Math.abs(row.pairTop[0] - row.pairTop[1]) < 0.5);
        const wide = v.width === 667 || v.width === 844;
        const wantHeight = wide ? (stacked ? 244 : 197) : (stacked ? 401 : 345);
        assert.ok(Math.abs(row.cardHeight - wantHeight) <= 0.5, `${tag}: card height is ${row.cardHeight}, want ${wantHeight}`);
      }
      console.log(`ok   ${tag}: Code row ${gapShown} px under Host a table (card ${Math.round(row.cardHeight)} px)`);

      const watch = page.getByRole("button", { name: "Watch", exact: true });
      assert.equal(await watch.count(), 0, `${tag}: Watch before a code`);
      const live = page.getByTestId("watch-announce");
      assert.equal(await live.getAttribute("aria-live"), "polite", `${tag}: Watch live region`);
      assert.equal(await live.textContent(), "", `${tag}: live region speaks before a code`);
      await page.getByRole("textbox", { name: "Join code" }).fill("ABC");
      assert.equal(await watch.count(), 0, `${tag}: Watch at 3 characters`);
      assert.equal(await live.textContent(), "", `${tag}: live region speaks at 3 characters`);
      await page.getByRole("textbox", { name: "Join code" }).fill("ABCD");
      await watch.waitFor();
      assert.equal(await live.textContent(), "Watch available", `${tag}: live region says Watch appeared`);
      await page.getByRole("textbox", { name: "Join code" }).fill("");
      await page.screenshot({ path: `test-results/title-prove-${v.width}x${v.height}${v.insets ? "-safe" : ""}.png` });

      assert.deepEqual(errors, [], `${tag}: console errors`);
      console.log(`ok   ${tag}: one primary (Play with bots), filled ${card.filled.join(" / ")}, card ${Math.round(card.heightShare * 100)} % tall, nothing clipped, Watch only at 4 characters`);
    } catch (e) {
      console.error(e);
      code = 1;
    } finally {
      await ctx.close();
    }
  }
  if (code === 0) console.log("title-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
