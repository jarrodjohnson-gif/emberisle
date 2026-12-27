// #3333: a host who left a running game can go back to it or close it, on a real host with real pages.
// Ada hosts, Bea sits down, both add a bot and start. Ada leaves from the Table menu, and Host a table answers with a card:
// "Your table CODE is still open", with Rejoin and Close table. Rejoin brings Ada back to the board as host, without the
// lobby on the way. Close table asks once, and Keep it goes back; the second Close table ends the game: Bea lands on the title with "The table closed.", and Ada hosts a new table.
// The card fits its tray at six sizes and at 200% text, is announced once, and gives the focus back to Host a table.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { hostPort } from "./proof-host-port.mjs";

const SHOTS = process.env.SHOTS_DIR || "test-results/hosting-card";
mkdirSync(SHOTS, { recursive: true });
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-hosting-card-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: path.join(rooms, "results"), OPEN_CAP: "100", TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" },
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const SIZES = [[320, 568], [568, 320], [844, 390], [466, 678], [1440, 900], [390, 844]];
const errors = [];
let vite, browser;
try {
  const port = await hostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${port}`;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async (name) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await context.addInitScript((n) => {
      localStorage.setItem("emberisle-name", n);
      localStorage.setItem("emberisle-jelly", "lite");
    }, name);
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${name}: ${e.message}`));
    page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
    await page.goto(url);
    await page.getByRole("button", { name: "Host a table" }).waitFor();
    return page;
  };
  const get = (page, key) => page.evaluate((k) => window.__emberisle.getState()[k], key);
  const onBoard = (page) => page.waitForFunction(() => { const s = window.__emberisle.getState(); return s.screen === "play" && s.state && !s.restoring; }, null, { timeout: 30_000 });
  const leave = async (page) => {
    await page.getByRole("button", { name: "Table menu" }).click();
    await page.getByRole("dialog", { name: "Table menu" }).getByRole("button", { name: "Leave table" }).click();
    await page.getByTestId("leave-confirm").getByRole("button", { name: "Leave" }).click();
    await page.getByRole("button", { name: "Host a table" }).waitFor();
  };

  const ada = await open("Ada");
  await ada.getByRole("button", { name: "Host a table" }).click();
  await ada.getByTestId("lobby-card").waitFor();
  const code = await get(ada, "code");
  const bea = await open("Bea");
  await bea.getByLabel("Join code").and(bea.locator("input")).fill(code);
  await bea.getByRole("button", { name: "Join", exact: true }).click();
  await bea.getByTestId("lobby-card").waitFor();
  await ada.getByTestId("add-bot").first().click();
  await ada.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
  for (const page of [ada, bea]) await page.getByRole("button", { name: "Ready", exact: true }).click();
  await ada.locator('button:not([disabled])', { hasText: /^Start$/ }).click();
  await Promise.all([onBoard(ada), onBoard(bea)]);
  console.log(`ok  table ${code}: Ada hosts, Bea and a bot play`);

  await leave(ada);
  assert.equal(await ada.evaluate(() => localStorage.getItem("emberisle-seat")), null, "leaving on purpose still forgets the seat a reload would rejoin");
  const card = ada.getByTestId("hosting-card");
  const ask = async () => {
    await ada.getByRole("button", { name: "Host a table" }).click();
    await card.waitFor();
  };
  await ask();
  assert.equal(await card.locator("p").first().textContent(), `Your table ${code} is still open`, "the card names the table");
  assert.deepEqual(await card.getByRole("button").allTextContents(), ["Rejoin", "Close table"], "the card's two buttons");
  assert.equal(await ada.getByText("You're already hosting a table.").count(), 0, "the card takes the old line's place");
  assert.equal(await ada.locator('[data-testid="title-card"] [role="alert"]').count(), 1, "one alert, so it is announced once");
  // The card scrolls itself into view, and the tray's own bottom padding shows under it.
  const gap = (page) => page.evaluate(() => {
    const tray = document.querySelector('[data-testid="title-card"]');
    const card = document.querySelector('[data-testid="hosting-card"]').getBoundingClientRect();
    return { below: tray.getBoundingClientRect().bottom - card.bottom, above: card.top - tray.getBoundingClientRect().top, pad: parseFloat(getComputedStyle(tray).paddingBottom) };
  });
  await ada.setViewportSize({ width: 568, height: 320 });
  await ada.reload();
  await ask();
  const room = await gap(ada);
  assert.ok(room.above >= 0 && room.below >= room.pad - 0.5, `568x320: the card has the tray's padding under it ${JSON.stringify(room)}`);
  const fits = async (step) => {
    for (const [width, height] of SIZES) {
      await ada.setViewportSize({ width, height });
      for (const text of ["100%", "200%"]) {
        const tag = `${step}, ${width}x${height} at ${text}`;
        const fit = await ada.evaluate(async (size) => {
          document.documentElement.style.fontSize = size;
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const card = document.querySelector('[data-testid="hosting-card"]');
          const tray = document.querySelector('[data-testid="title-card"]');
          card.scrollIntoView({ block: "nearest" });
          const r = (el) => { const b = el.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height }; };
          const words = [...card.querySelectorAll("p, button")].map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            return { name: el.textContent, text: r(range), box: r(el) };
          });
          return { card: r(card), tray: r(tray), words, wide: tray.scrollWidth - tray.clientWidth };
        }, text);
        assert.ok(fit.wide <= 0, `${tag}: the tray does not scroll sideways`);
        assert.ok(fit.card.left >= fit.tray.left && fit.card.right <= fit.tray.right, `${tag}: the card is inside the tray ${JSON.stringify(fit)}`);
        for (const { name, text: t, box } of fit.words) {
          assert.ok(t.left >= box.left - 0.5 && t.right <= box.right + 0.5 && t.top >= box.top - 0.5 && t.bottom <= box.bottom + 0.5, `${tag}: "${name}" is not cut ${JSON.stringify({ t, box })}`);
          if (["Rejoin", "Keep it", "Close table"].includes(name)) assert.ok(box.w >= 44 && box.h >= 44, `${tag}: "${name}" is a 44 px target`);
        }
        if (text === "100%") assert.ok(fit.card.top >= fit.tray.top - 0.5 && fit.card.bottom <= fit.tray.bottom + 0.5, `${tag}: the whole card shows at once ${JSON.stringify(fit)}`);
        await ada.screenshot({ path: path.join(SHOTS, `${step}-${width}x${height}-${text.replace("%", "")}.png`) });
      }
      await ada.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }
  };
  await fits("card");
  console.log(`ok  the card fits its tray at ${SIZES.length} sizes, at 100% and 200% text`);

  // Rejoin: back on the board as host, and no lobby on the way.
  await ada.evaluate(() => {
    window.__screens = [];
    window.__emberisle.subscribe((s) => window.__screens.push(s.screen));
  });
  await card.getByRole("button", { name: "Rejoin" }).click();
  await onBoard(ada);
  assert.deepEqual([await get(ada, "code"), await get(ada, "isHost"), await get(ada, "hosting")], [code, true, null], "Rejoin seats Ada at the same table as host");
  assert.ok(!(await ada.evaluate(() => window.__screens)).includes("lobby"), "the way back never shows the lobby");
  assert.equal(await get(bea, "screen"), "play", "Bea plays on");
  console.log("ok  Rejoin: back on the board as host");

  // Close table: the game ends for Bea too, and hosting is free.
  await leave(ada);
  await ask();
  const close = card.getByRole("button", { name: "Close table" });
  const focused = () => ada.evaluate(() => document.activeElement?.textContent);
  // The question comes up under the finger with Keep it: no part of the pressed button becomes the Close table that ends the
  // game, at every size and text size.
  const box = (name) => ada.evaluate((n) => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = [...document.querySelectorAll('[data-testid="hosting-card"] button')].find((x) => x.textContent === n);
    const { left, right, top, bottom } = el.getBoundingClientRect();
    done({ left, right, top, bottom });
  }))), name);
  for (const [width, height] of [...SIZES, [360, 640], [667, 375], [430, 932]]) {
    await ada.setViewportSize({ width, height });
    for (const text of ["100%", "125%", "150%", "200%"]) {
      await ada.evaluate((size) => { document.documentElement.style.fontSize = size; document.querySelector('[data-testid="hosting-card"]').scrollIntoView({ block: "nearest" }); }, text);
      await close.scrollIntoViewIfNeeded();
      const pressed = await box("Close table");
      await close.evaluate((el) => el.click()); // no scroll of Playwright's own between the two boxes
      const ends = await box("Close table");
      const apart = ends.right <= pressed.left || ends.left >= pressed.right || ends.bottom <= pressed.top || ends.top >= pressed.bottom;
      assert.ok(apart, `${width}x${height} at ${text}: a second tap anywhere on the pressed button does not close the table ${JSON.stringify({ pressed, ends })}`);
      await card.getByRole("button", { name: "Keep it" }).click();
    }
    await ada.evaluate(() => { document.documentElement.style.fontSize = ""; });
  }
  await close.click();
  assert.equal(await card.locator("p").first().textContent(), `Close table ${code} for everyone?`, "Close table asks first");
  assert.deepEqual([(await card.getByRole("button").allTextContents()).sort(), await focused()], [["Close table", "Keep it"], "Keep it"], "the question's two buttons, with the focus on the safe one");
  assert.equal(await ada.locator('[data-testid="title-card"] [role="alert"]').count(), 1, "the question is one alert");
  await fits("confirm");
  await card.getByRole("button", { name: "Keep it" }).click();
  assert.deepEqual([await card.getByRole("button").allTextContents(), await focused()], [["Rejoin", "Close table"], "Close table"], "Keep it goes back");
  assert.equal(await get(bea, "screen"), "play", "nothing closed yet");
  await close.click();
  await card.getByRole("button", { name: "Keep it" }).waitFor();
  await close.click();
  await card.waitFor({ state: "detached" });
  assert.equal(await ada.evaluate(() => document.activeElement?.textContent), "Host a table", "the focus goes back to Host a table");
  assert.equal(await ada.locator('[data-testid="title-card"] [role="alert"]').count(), 0, "no error is left behind");
  await bea.getByText("The table closed.").waitFor();
  assert.deepEqual([await get(bea, "screen"), await get(bea, "net")], ["title", null], "Bea is on the title and dials no more");
  await ada.getByRole("button", { name: "Host a table" }).click();
  await ada.getByTestId("lobby-card").waitFor();
  const fresh = await get(ada, "code");
  assert.ok(fresh !== code && fresh.length === 4, `a new table opens (${fresh})`);
  console.log(`ok  Close table: Bea hears it, and Ada hosts ${fresh}`);

  // A browser that never held the host seat's secret says where the table is, and offers nothing it cannot do.
  const key = await ada.evaluate(() => localStorage.getItem("emberisle-host-tags"));
  const other = await open("Cy");
  await other.evaluate((k) => localStorage.setItem("emberisle-host-tags", k), key);
  await other.getByRole("button", { name: "Host a table" }).click();
  await other.getByText(`Your table ${fresh} is still open. Go back to it on the device you used.`).waitFor();
  assert.equal(await other.getByTestId("hosting-card").count(), 0, "no card without the seat");
  console.log("ok  without the seat's secret there is a line, not a card");

  assert.deepEqual(errors, [], "zero browser errors");
  console.log("hosting-card-prove: ok");
} finally {
  await browser?.close().catch(() => {});
  await vite?.close().catch(() => {});
}
process.exit(0);
