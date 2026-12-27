// #643 "My numbers": at 1180x820 and 956x440, and (#2566) at the Duo, SE and small-phone sizes with safe-area insets (#1509: the upright phone table has no numbers; upright-table-prove checks that), on a hotseat table with the seat's outposts and a stronghold placed,
// 1. the strip lists exactly the numbers on the hexes touching the seat's buildings, most pips first (ties by the lower);
// 2. a stronghold's hexes show their good twice;
// 3. rolling one of the numbers lights its chip, and it goes out after about 1.2 s;
// 4. before the seat's first outpost there is no strip;
// 5. the strip never moves the map: the tray's height, the declared hole and the live hole are the same with it shown as
//    without, and the live hole stays inside the declared one;
// 6. (#2974) at 890x626 and 956x440 the strip may use its whole row, at 100% and 200% text;
// 7. (#2985) there, with a chip ending right at the row's edge, an arrow at the edge shows there are more; it is gone at the end
//    of the swipe and when every chip fits, and it changes neither the row's height nor the swipe's length;
// 8. (#3131) at 890x626, 956x440 and 568x320, while chips are hidden, Tab reaches the strip, its focus ring is drawn whole and clear
//    of the End turn row, and the right arrow key scrolls it; when every chip fits, Tab passes it by.
// Screenshots to test-results/my-numbers-<size>.png. Run: npm run my-numbers-prove
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 60_000;
const PORT = Number(process.env.VITE_PORT) || 8152;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const failures = [];
// #2566: the sideways Duo and SE sizes, each with the safe-area insets from hud-safe-area-prove.mjs. The upright sizes (626x890,
// 466x678, 320x568) are left out on purpose: the upright table shows no numbers strip (#1509; upright-table-prove checks that).
const VIEWS = [
  { w: 1180, h: 820 },
  { w: 956, h: 440 },
  { w: 890, h: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { w: 678, h: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { w: 568, h: 320, insets: { top: 0, right: 44, bottom: 0, left: 44 } },
];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) failures.push(name);
};
const frames = (page, n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);
let code = 0;
try {
  for (const { w, h, insets } of VIEWS) {
    const tag = `${w}x${h}`;
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, isMobile: true, hasTouch: true });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
    const page = await ctx.newPage();
    if (insets) await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
    page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
    await page.goto(`http://127.0.0.1:${PORT}/`);
    await page.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: STEP_MS });
    await page.getByRole("button", { name: "Pass and play" }).click();
    await page.waitForFunction(() => window.__emberisle?.getState().state && window.__isle.lastState, null, { timeout: STEP_MS });
    await page.evaluate(() => { const g = window.__emberisle; while (g.getState().state.phase === "rollOff") g.getState().dispatch({ type: "roll" }); });
    await page.waitForFunction(() => !document.querySelector('[data-testid="banner"]'), null, { timeout: STEP_MS });

    // The main phase for seat 0, with or without its buildings; the dice show a number no building touches.
    const deal = (withBuildings) =>
      page.evaluate((withBuildings) => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        const me = st.players[0].id;
        st.current = me;
        st.phase = "main";
        st.dice = [1, 1];
        st.seq++;
        for (const p of st.players) p.resources = { timber: 4, clay: 3, wool: 2, grain: 5, ore: 2 };
        for (const v of st.vertices) if (v.building?.playerId === me) v.building = null;
        if (withBuildings) {
          // Three corners well apart, each on numbered hexes: two outposts and a stronghold.
          const hexes = new Map(st.hexes.map((x) => [x.id, x]));
          const picks = [];
          for (const v of st.vertices) {
            if (picks.length === 3) break;
            if (v.building || v.hexes.filter((id) => hexes.get(id)?.pip).length < 2) continue;
            if (picks.some((q) => Math.hypot(q.x - v.x, q.z - v.z) < 2.5)) continue;
            picks.push(v);
          }
          picks.forEach((v, i) => (v.building = { playerId: me, kind: i === 2 ? "stronghold" : "outpost" }));
        }
        g.setState({ state: st, localId: me, banner: null, error: null });
        return me;
      }, withBuildings);
    const measure = async () => {
      await frames(page, 6);
      await page.waitForTimeout(200);
      return page.evaluate(() => ({
        live: window.__isle.liveInsets(),
        hole: window.__isle.insets(),
        stack: document.querySelector("[data-hud-stack]").getBoundingClientRect().height,
        strip: !!document.querySelector('[data-testid="my-numbers"]'),
      }));
    };

    await deal(false);
    const bare = await measure();
    check(`4 ${tag}: no strip before the seat's first outpost`, !bare.strip);
    const me = await deal(true);
    const shown = await measure();
    check(`5 ${tag}: the strip is shown`, shown.strip);

    // 1, 2: the expected numbers, worked out here from the board, not by the component.
    const want = await page.evaluate((me) => {
      const st = window.__emberisle.getState().state;
      const hexes = new Map(st.hexes.map((x) => [x.id, x]));
      const by = {};
      for (const v of st.vertices) {
        if (v.building?.playerId !== me) continue;
        for (const id of v.hexes) {
          const x = hexes.get(id);
          if (!x?.pip || x.terrain === "waste") continue;
          (by[x.pip] ??= []).push(...Array(v.building.kind === "stronghold" ? 2 : 1).fill(x.terrain));
        }
      }
      const pips = (n) => 6 - Math.abs(7 - n);
      const order = Object.keys(by).map(Number).sort((a, b) => pips(b) - pips(a) || a - b);
      return order.map((n) => ({ n, goods: by[n].sort().join(",") }));
    }, me);
    const got = await page.$$eval('[data-testid="my-numbers"] > li', (els) => els.map((e) => ({ n: Number(e.dataset.n), goods: e.dataset.goods.split(",").sort().join(","), icons: e.querySelectorAll("svg").length })));
    check(`1 ${tag}: the strip lists exactly the numbers on the seat's hexes, most pips first`, JSON.stringify(got.map((g) => g.n)) === JSON.stringify(want.map((x) => x.n)), `${got.map((g) => g.n).join(" ")} (want ${want.map((x) => x.n).join(" ")})`);
    check(`1 ${tag}: each chip pays the goods its hexes give`, JSON.stringify(got.map((g) => g.goods)) === JSON.stringify(want.map((x) => x.goods)));
    check(`2 ${tag}: one icon per paying building, a stronghold twice`, got.every((g) => g.icons === g.goods.split(",").length) && got.some((g) => g.icons >= 2), got.map((g) => `${g.n}:${g.icons}`).join(" "));

    // 5: the map does not move.
    check(`5 ${tag}: the tray is the same height with the strip`, Math.abs(shown.stack - bare.stack) < 0.5, `${bare.stack.toFixed(1)} -> ${shown.stack.toFixed(1)}`);
    check(`5 ${tag}: the declared hole is unchanged`, JSON.stringify(shown.hole) === JSON.stringify(bare.hole));
    check(`5 ${tag}: the live hole is unchanged and inside the declared one`, ["top", "right", "bottom", "left"].every((k) => Math.abs(shown.live[k] - bare.live[k]) < 0.5 && shown.live[k] <= shown.hole[k] + 0.5), JSON.stringify(shown.live));
    await page.screenshot({ path: `test-results/my-numbers-${tag}.png` });

    // 3: roll the strip's top number.
    const top = got[0]?.n ?? 8;
    await page.evaluate((top) => {
      const g = window.__emberisle;
      const st = structuredClone(g.getState().state);
      st.dice = top > 6 ? [6, top - 6] : [1, top - 1];
      st.rolls = (st.rolls ?? 0) + 1;
      st.seq++;
      g.setState({ state: st });
    }, top);
    await frames(page, 4);
    // #3234: it is the person's own roll, so the chip waits for their dice to land, up to 600 ms.
    await page.waitForFunction(() => !document.querySelector(".roll-air"), null, { timeout: 5000 });
    await frames(page, 4);
    const lit = await page.$$eval('[data-testid="my-numbers"] > li[data-lit]', (els) => els.map((e) => Number(e.dataset.n)));
    check(`3 ${tag}: a roll of ${top} lights its chip, and only it`, lit.length === 1 && lit[0] === top, JSON.stringify(lit));
    await page.screenshot({ path: `test-results/my-numbers-${tag}-lit.png` });
    await page.waitForTimeout(1600);
    const after = await page.$$eval('[data-testid="my-numbers"] > li[data-lit]', (els) => els.length);
    check(`3 ${tag}: the chip goes out after about 1.2 s`, after === 0);

    // 6 (#2974): in the control column nothing shares the numbers row, so with more chips than fit in 62% the strip is as wide as
    // its row. Three strongholds, at 100% and 200% text.
    if (w === 890 || w === 956) {
      await page.evaluate(() => {
        const g = window.__emberisle;
        const st = structuredClone(g.getState().state);
        for (const v of st.vertices) if (v.building?.playerId === st.players[0].id) v.building.kind = "stronghold";
        // Every land pays clay, so no green or blue goods icon at the edge is counted as the arrow's teal (check 7).
        for (const x of st.hexes) if (x.terrain !== "waste") x.terrain = "clay";
        st.seq++;
        g.setState({ state: st });
      });
      for (const scale of [1, 2]) {
        await page.evaluate((scale) => { document.documentElement.style.fontSize = `${16 * scale}px`; }, scale);
        await measure();
        const m = await page.$eval('[data-testid="my-numbers"]', (el) => ({ strip: el.getBoundingClientRect().width, row: el.parentElement.getBoundingClientRect().width, chips: el.scrollWidth, column: el.parentElement.classList.contains("tray-numbers") }));
        check(`6 ${tag}@${scale * 100}%: the strip is as wide as its row when the chips need it`, m.column && m.chips > m.row * 0.62 + 1 && Math.abs(m.strip - m.row) < 1, JSON.stringify(m));
        await page.screenshot({ path: `test-results/my-numbers-${tag}-${scale * 100}.png` });

        // 7: narrow the strip until its second chip ends at its edge, so no chip is cut there (the case that showed nothing).
        const strip = page.locator('[data-testid="my-numbers"]');
        // Teal pixels of the arrow in the strip's last 12 px, and the strip's sizes.
        const sign = async () => {
          await frames(page, 4);
          const box = await strip.boundingBox();
          const png = (await page.screenshot({ clip: { x: box.x + box.width - 12, y: box.y, width: 12, height: box.height } })).toString("base64");
          const teal = await page.evaluate(async (png) => {
            const img = new Image();
            img.src = `data:image/png;base64,${png}`;
            await img.decode();
            const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d");
            c.drawImage(img, 0, 0);
            const d = c.getImageData(0, 0, img.width, img.height).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (Math.hypot(d[i] - 0x24, d[i + 1] - 0x6d, d[i + 2] - 0x72) < 60) n++;
            return n;
          }, png);
          return { teal, ...(await strip.evaluate((el) => ({ height: el.getBoundingClientRect().height, length: el.scrollWidth, left: el.scrollLeft }))) };
        };
        const natural = await strip.evaluate((el) => el.scrollWidth);
        await strip.evaluate((el) => { el.style.maxWidth = `${el.children[1].getBoundingClientRect().right - el.getBoundingClientRect().left}px`; });
        const rest = await sign();
        check(`7 ${tag}@${scale * 100}%: an arrow at the edge shows more chips`, rest.teal >= 5 && rest.left === 0, JSON.stringify(rest));
        check(`7 ${tag}@${scale * 100}%: the arrow leaves the row 20 px and the swipe as long`, rest.height === 20 && rest.length === natural, `${natural} -> ${rest.length}`);
        const restLength = rest.length;
        await page.screenshot({ path: `test-results/my-numbers-${tag}-${scale * 100}-more.png` });
        await strip.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
        const end = await sign();
        check(`7 ${tag}@${scale * 100}%: the arrow is gone at the end of the swipe`, end.left > 0 && end.teal === 0 && end.length === restLength, JSON.stringify(end));
        // One outpost on lands that all roll 8: a single chip. The strip stays in its column, so the pixels read are the tray's
        // (widened past the column it was clipped, and the island's own colours were read).
        await strip.evaluate((el) => { el.scrollLeft = 0; el.style.maxWidth = ""; });
        const full = await page.evaluate(() => {
          const g = window.__emberisle;
          const full = g.getState().state;
          const st = structuredClone(full);
          st.vertices.filter((v) => v.building?.playerId === st.players[0].id).forEach((v, i) => (v.building = i ? null : { ...v.building, kind: "outpost" }));
          for (const x of st.hexes) if (x.terrain !== "waste") x.pip = 8;
          st.seq++;
          g.setState({ state: st });
          return full;
        });
        const fits = { ...(await sign()), ...(await strip.evaluate((el) => ({ chips: el.children.length, over: el.scrollWidth - el.clientWidth }))) };
        check(`7 ${tag}@${scale * 100}%: no arrow when every chip fits`, fits.chips === 1 && fits.over <= 0 && fits.teal === 0, JSON.stringify(fits));
        await page.evaluate((full) => window.__emberisle.setState({ state: { ...full, seq: full.seq + 2 } }), full);
        await measure();
      }
    }
    // 8 (#3131): the strip from the keyboard, at 100% text. Every building a stronghold, so there are more chips than fit.
    if (w === 890 || w === 956 || w === 568) {
      const strip = page.locator('[data-testid="my-numbers"]');
      const buildings = (many) =>
        page.evaluate((many) => {
          document.activeElement?.blur();
          document.documentElement.style.fontSize = "";
          const g = window.__emberisle;
          const st = structuredClone(g.getState().state);
          const mine = st.vertices.filter((v) => v.building?.playerId === st.players[0].id);
          mine.forEach((v, i) => (v.building = many || !i ? { ...v.building, kind: many ? "stronghold" : "outpost" } : null));
          if (!many) for (const x of st.hexes) if (x.terrain !== "waste") x.pip = 8;
          st.seq++;
          g.setState({ state: st });
        }, many);
      // Press Tab until the strip has the focus, or until the page has been gone through.
      const tabTo = async () => {
        for (let i = 0; i < 60; i++) {
          await page.keyboard.press("Tab");
          if (await strip.evaluate((el) => el === document.activeElement)) return true;
        }
        return false;
      };
      await buildings(true);
      await frames(page, 4);
      const stop = await strip.evaluate((el) => ({ tab: el.getAttribute("tabindex"), over: el.scrollWidth - el.clientWidth }));
      check(`8 ${tag}: the strip is a Tab stop while chips are hidden`, stop.over > 1 && stop.tab === "0" && (await tabTo()), JSON.stringify(stop));
      await frames(page, 4);
      // The ring as drawn: the pixel 2 px clear of the strip, at a quarter, half and three quarters of each side, in its own colour.
      const ring = async () => {
        const box = await strip.boundingBox();
        const png = (await page.screenshot()).toString("base64");
        return strip.evaluate(async (el, { png, box }) => {
          const img = new Image();
          img.src = `data:image/png;base64,${png}`;
          await img.decode();
          const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d");
          c.drawImage(img, 0, 0);
          const want = getComputedStyle(el).outlineColor.match(/\d+/g).map(Number);
          const drawn = (x, y) => Math.hypot(...[...c.getImageData(Math.floor(x), Math.floor(y), 1, 1).data].slice(0, 3).map((v, i) => v - want[i])) < 30;
          const at = [0.25, 0.5, 0.75];
          const side = { top: (t) => [box.x + box.width * t, box.y - 3], bottom: (t) => [box.x + box.width * t, box.y + box.height + 2], left: (t) => [box.x - 3, box.y + box.height * t], right: (t) => [box.x + box.width + 2, box.y + box.height * t] };
          return Object.fromEntries(Object.entries(side).map(([name, point]) => [name, at.filter((t) => drawn(...point(t))).length]));
        }, { png, box });
      };
      const atRest = await ring();
      check(`8 ${tag}: its focus ring is drawn whole`, Object.values(atRest).every((n) => n === 3), JSON.stringify(atRest));
      await page.screenshot({ path: `test-results/my-numbers-${tag}-focus.png` });
      await page.keyboard.press("ArrowRight");
      const moved = await page.waitForFunction(() => document.querySelector('[data-testid="my-numbers"]').scrollLeft > 0, null, { timeout: 5000 }).then(() => true, () => false);
      check(`8 ${tag}: the right arrow key scrolls it`, moved);
      // At the end there is no arrow, so the plain right-hand fade would be back, and cut the ring.
      await strip.evaluate((el) => { el.scrollLeft = el.scrollWidth; });
      await frames(page, 4);
      const atEnd = await ring();
      check(`8 ${tag}: the ring is whole at the end too`, Object.values(atEnd).every((n) => n === 3), JSON.stringify(atEnd));
      await buildings(false);
      await frames(page, 4);
      const one = await strip.evaluate((el) => ({ tab: el.getAttribute("tabindex"), over: el.scrollWidth - el.clientWidth }));
      check(`8 ${tag}: Tab passes it by when every chip fits`, one.over <= 0 && one.tab === null && !(await tabTo()), JSON.stringify(one));
    }
    await ctx.close();
  }
  if (errors.length) throw new Error(`console errors:\n${errors.join("\n")}`);
  if (failures.length) throw new Error(`${failures.length} check(s) failed`);
  console.log("my-numbers-prove: ok");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
}
process.exit(code);
