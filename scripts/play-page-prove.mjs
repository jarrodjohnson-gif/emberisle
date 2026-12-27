// #3335: the Play page's errors, Watch and default names, on a real host, upright and sideways.
// 1. A wrong code: one alert, in ink with an icon (never the link colour), 4.5:1 or better, announced once, and no Watch.
// 2. Watch shows for a lobby's code and a started table's code, and when no host answers.
// 3. An untouched name follows the picked colour; a typed one never changes, over a reload too. A guest who touched
//    nothing sits down beside "Ember" as "Tide", not "Ember 2".
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { hostPort } from "./proof-host-port.mjs";

const SHOTS = process.env.SHOTS_DIR || "test-results/play-page";
mkdirSync(SHOTS, { recursive: true });
const rooms = mkdtempSync(path.join(tmpdir(), "emberisle-play-page-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: path.join(rooms, "results"), OPEN_CAP: "100", TURN_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" },
});
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const SIZES = [[390, 844], [844, 390]];
const NAMES = ["Ember", "Tide", "Dune", "Pine"];
const WRONG = "ZZZZ";
const errors = [];
let vite, browser;
try {
  const port = await hostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const site = `http://127.0.0.1:${vite.httpServer.address().port}/`;
  browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const open = async (who, [width, height], hostUrl = `ws://127.0.0.1:${port}`) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
    await context.addInitScript(() => localStorage.setItem("emberisle-jelly", "lite"));
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
    await page.goto(`${site}?host=${hostUrl}`);
    await page.getByRole("button", { name: "Host a table" }).waitFor();
    return page;
  };
  const watch = (page) => page.getByRole("button", { name: "Watch", exact: true });
  const codeField = (page) => page.getByRole("textbox", { name: "Join code" });
  const nameField = (page) => page.getByRole("textbox", { name: "Your name" });
  const openSeat = async (page) => {
    await page.locator("summary[aria-label='Your seat']").click();
    await nameField(page).waitFor();
  };

  // One table in its lobby, hosted by a player who touched nothing.
  const ada = await open("Ada", SIZES[0]);
  await ada.getByRole("button", { name: "Host a table" }).click();
  await ada.getByTestId("lobby-card").waitFor();
  const code = await ada.evaluate(() => window.__emberisle.getState().code);

  for (const size of SIZES) {
    const tag = size.join("x");
    const page = await open(tag, size);
    // Everything that comes into the page from here on: a Watch button, and each time the error is said.
    await page.evaluate(() => {
      window.__seen = { watch: 0, said: [] };
      let last = "";
      new MutationObserver(() => {
        if ([...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Watch")) window.__seen.watch++;
        const now = [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent).join("|");
        if (now !== last && now) window.__seen.said.push(now);
        last = now;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    const line = async (text) => {
      const alert = page.locator('[role="alert"]', { hasText: text });
      await alert.waitFor();
      const look = await alert.evaluate((el) => {
        const px = (color) => {
          const c = document.createElement("canvas").getContext("2d");
          c.fillStyle = color;
          c.fillRect(0, 0, 1, 1);
          return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3);
        };
        const lum = (rgb) => rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const root = getComputedStyle(document.documentElement);
        const words = px(getComputedStyle(el).color), icon = el.querySelector("svg"), box = el.getBoundingClientRect(), i = icon?.getBoundingClientRect();
        const ground = px(getComputedStyle(document.querySelector('[data-testid="title-card"]')).backgroundColor);
        const [hi, lo] = [lum(words), lum(ground)].sort((a, b) => b - a);
        const tray = document.querySelector('[data-testid="title-card"]').getBoundingClientRect();
        return {
          words, ink: px(root.getPropertyValue("--color-fg")), links: [px(root.getPropertyValue("--color-accent-ink")), px(root.getPropertyValue("--color-accent"))],
          contrast: (hi + 0.05) / (lo + 0.05), icon: icon && { w: i.width, h: i.height, hidden: icon.getAttribute("aria-hidden"), inside: i.left >= box.left && i.right <= box.right },
          inside: box.left >= tray.left && box.right <= tray.right && box.top >= tray.top - 0.5 && box.bottom <= tray.bottom + 0.5,
        };
      });
      assert.deepEqual(look.words, look.ink, `${tag}: "${text}" is in ink ${JSON.stringify(look)}`);
      for (const link of look.links) assert.notDeepEqual(look.words, link, `${tag}: "${text}" is not in the link colour`);
      assert.ok(look.contrast >= 4.5, `${tag}: "${text}" is ${look.contrast.toFixed(2)}:1, want 4.5:1`);
      assert.ok(look.icon && look.icon.w >= 16 && look.icon.h >= 16 && look.icon.hidden === "true" && look.icon.inside, `${tag}: "${text}" has its icon ${JSON.stringify(look.icon)}`);
      assert.ok(look.inside, `${tag}: "${text}" is inside the tray`);
      return look.contrast;
    };
    await codeField(page).fill("ZZ");
    await page.getByRole("button", { name: "Join", exact: true }).click();
    await line("Enter the 4-letter code.");
    await codeField(page).fill(WRONG);
    await page.getByRole("button", { name: "Join", exact: true }).click();
    const contrast = await line("No table with that code");
    await page.screenshot({ path: path.join(SHOTS, `wrong-code-${tag}.png`) });
    // Past the 1.5 s an unanswered code waits, and past the next peek at 5 s.
    await page.waitForTimeout(5600);
    const seen = await page.evaluate(() => window.__seen);
    assert.equal(seen.watch, 0, `${tag}: Watch never shows for a wrong code`);
    assert.deepEqual(seen.said, ["Enter the 4-letter code.", "No table with that code"], `${tag}: each error is said once`);
    assert.equal(await page.getByTestId("watch-announce").textContent(), "", `${tag}: nothing says Watch is available`);
    // Typed and left alone, a wrong code still brings no Watch; the table's own code does.
    await codeField(page).fill("YYYY");
    await page.waitForTimeout(2200);
    assert.equal(await watch(page).count(), 0, `${tag}: no Watch for a wrong code that was only typed`);
    await codeField(page).fill(code);
    await watch(page).waitFor();
    assert.equal(await page.getByTestId("watch-announce").textContent(), "Watch available", `${tag}: Watch for a table's code`);
    console.log(`ok  ${tag}: a wrong code says so once, in ink with an icon (${contrast.toFixed(1)}:1), and has no Watch; the table's code has it`);

    await codeField(page).fill("");
    await openSeat(page);
    assert.equal(await nameField(page).inputValue(), "Ember", `${tag}: before a pick, the name is Ember`);
    for (const name of [...NAMES].reverse()) {
      await page.getByRole("radio", { name }).click();
      assert.equal(await nameField(page).inputValue(), name, `${tag}: ${name}'s colour brings its name`);
      assert.equal(await page.locator("summary[aria-label='Your seat'] span").last().textContent(), name, `${tag}: the seat row says ${name}`);
      if (name === "Tide") await page.screenshot({ path: path.join(SHOTS, `colour-${tag}.png`) });
    }
    await page.getByRole("radio", { name: "Dune" }).click();
    await page.reload();
    await openSeat(page);
    assert.equal(await nameField(page).inputValue(), "Dune", `${tag}: a reload keeps the colour's name`);
    for (const typed of ["Zed", "Ember"]) {
      await nameField(page).fill(typed);
      await nameField(page).blur();
      await page.reload();
      await openSeat(page);
      for (const name of NAMES) {
        await page.getByRole("radio", { name }).click();
        assert.equal(await nameField(page).inputValue(), typed, `${tag}: the typed name ${typed} survives ${name}'s colour`);
      }
    }
    await nameField(page).fill("");
    await nameField(page).blur();
    assert.equal(await nameField(page).inputValue(), "Pine", `${tag}: a cleared name goes back to the colour's`);
    console.log(`ok  ${tag}: an untouched name follows the colour; a typed one stays`);
    await page.context().close();
  }

  // No host to ask: Watch still shows, so a slow or dead line never hides it.
  const lone = await open("no host", SIZES[0], "ws://127.0.0.1:9");
  await codeField(lone).fill(WRONG);
  await watch(lone).waitFor();
  await lone.context().close();
  console.log("ok  with no answer from the host, Watch shows");

  // A guest who touched nothing takes the seat's colour name.
  const bea = await open("Bea", SIZES[0]);
  await codeField(bea).fill(code);
  await watch(bea).waitFor();
  await bea.getByRole("button", { name: "Join", exact: true }).click();
  await bea.getByTestId("lobby-card").waitFor();
  assert.deepEqual(await bea.evaluate(() => window.__emberisle.getState().seats.map((s) => s.name)), ["Ember", "Tide"], "host and guest have a name each");
  console.log("ok  an untouched guest beside Ember is Tide");

  // The started table's code still brings Watch.
  await ada.getByTestId("add-bot").first().click();
  await ada.waitForFunction(() => window.__emberisle.getState().seats.length === 3);
  for (const page of [ada, bea]) await page.getByRole("button", { name: "Ready", exact: true }).click();
  await ada.locator("button:not([disabled])", { hasText: /^Start$/ }).click();
  await bea.waitForFunction(() => window.__emberisle.getState().screen === "play");
  const cy = await open("Cy", SIZES[0]);
  await codeField(cy).fill(code);
  await watch(cy).click();
  await cy.waitForFunction(() => window.__emberisle.getState().spectator);
  console.log("ok  a started table's code brings Watch, and it opens the table");

  assert.deepEqual(errors, [], "zero page errors");
  console.log("play-page-prove: ok");
} finally {
  await browser?.close().catch(() => {});
  await vite?.close().catch(() => {});
}
process.exit(0);
