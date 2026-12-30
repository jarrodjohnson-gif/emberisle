// #1430: the lobby code is the copy button. A tap copies the join link (never a share sheet), and the code fades to a small
// "Copied" in the same spot and back, so nothing moves and no room is added. Copy and Copy link are gone. #3334: Invite is
// back beside the code (Jarrod's pick): it opens the share sheet, or copies the link where there is none. Table and
// Play games are two tab boxes 8 px apart, and on a phone held sideways the chat runs from the top of the card.
// Real host, two real clients, through the Vite dev server.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { hostPort as waitForHostPort } from "./proof-host-port.mjs";
import { createServer } from "vite";

let rooms;
let host;
let hostPort;
let vite;
let url;
let browser;
process.on("exit", () => {
  if (host && host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const errors = [];
// The safe-area insets the next client() applies (#2700); null leaves the browser's own none.
let insets = null;

async function client(name, viewport, { touch = viewport.width < 1000, motion = "reduce" } = {}) {
  const context = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1, reducedMotion: motion });
  const page = await context.newPage();
  if (insets) await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  await page.addInitScript((n) => {
    localStorage.setItem("emberisle-name", n);
    localStorage.setItem("emberisle-jelly", "lite");
    window.__copies = [];
    window.__shares = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { if (window.__blocked) throw new Error("blocked"); window.__copies.push(t); } } });
    Object.defineProperty(navigator, "share", { configurable: true, value: async (d) => { window.__shares.push(d); } });
  }, name);
  await page.goto(url);
  await page.waitForFunction(() => !!window.__emberisle);
  return page;
}

const box = (page, selector) => page.locator(selector).first().evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
});
const near = (a, b, label) => assert.ok(Math.abs(a - b) <= 0.5, `${label} (${a} vs ${b})`);

// The header holds the code, Invite and, for the host, the Numbers switch (#1156, owner answer B). A tap on the code copies the
// join link, fades the code to "Copied" in place, and fades back.
async function copies(page, tag, code) {
  for (const gone of ["Copy", "Copy link", "Share"]) assert.equal(await page.getByRole("button", { name: gone, exact: true }).count(), 0, `${tag}: no ${gone} button`);
  assert.deepEqual(await page.locator(".lobby-header button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label"))), [`Table code ${[...code].join(" ")}. Copy link`, ...(page.viewportSize().width > 340 ? ["Invite"] : []), "Random numbers"], `${tag}: the header holds only the code, one Invite (not at 320x568) and the Numbers switch`);
  const button = page.getByRole("button", { name: `Table code ${[...code].join(" ")}. Copy link ${code}`, exact: true });
  await button.waitFor();
  const want = new URL(url);
  want.search = "";
  want.searchParams.set("code", code);
  want.searchParams.set("host", `ws://127.0.0.1:${hostPort}`);

  const rest = await box(page, ".lobby-code");
  const header = await box(page, ".lobby-header");
  assert.ok(rest.h >= 44 && rest.w >= 44, `${tag}: the code is a 44 px target (${rest.w}x${rest.h})`);
  assert.ok(rest.x >= header.x - 0.5 && rest.right <= header.right + 0.5, `${tag}: the code stays inside its header`);
  await button.click();
  await page.locator(".lobby-code[data-copied]").waitFor();
  assert.equal(await page.evaluate(() => window.__copies.at(-1)), want.href, `${tag}: a tap copies the join link`);
  assert.deepEqual(await page.evaluate(() => window.__shares), [], `${tag}: a tap never opens a share sheet`);
  const on = await page.locator(".lobby-code").evaluate((el) => {
    const code = el.querySelector('[data-testid="table-code"]');
    const said = el.querySelector("span:last-child");
    const rg = document.createRange();
    rg.selectNodeContents(said);
    const t = rg.getBoundingClientRect(), b = el.getBoundingClientRect();
    return {
      code: code.textContent, codeOpacity: getComputedStyle(code).opacity, codeFont: parseFloat(getComputedStyle(code).fontSize),
      said: said.textContent, saidOpacity: getComputedStyle(said).opacity, saidFont: parseFloat(getComputedStyle(said).fontSize),
      inside: t.left >= b.left && t.right <= b.right && t.top >= b.top && t.bottom <= b.bottom,
      live: document.querySelector('[data-testid="copy-status"]').textContent,
    };
  });
  assert.deepEqual([on.code, on.codeOpacity, on.said, on.saidOpacity, on.live], [code, "0", "Copied", "1", "Copied"], `${tag}: the code fades to "Copied" and the live line says so ${JSON.stringify(on)}`);
  assert.ok(on.saidFont <= 13 && on.saidFont < on.codeFont, `${tag}: "Copied" is small (${on.saidFont} px, code ${on.codeFont} px)`);
  assert.ok(on.inside, `${tag}: "Copied" sits inside the code's own box`);
  const held = await box(page, ".lobby-code");
  for (const k of ["x", "y", "w", "h"]) near(held[k], rest[k], `${tag}: the code button keeps its ${k} while "Copied" shows`);
  await page.locator(".lobby-code:not([data-copied])").waitFor({ timeout: 2500 });
  assert.equal(await page.getByTestId("table-code").evaluate((el) => getComputedStyle(el).opacity), "1", `${tag}: the code fades back`);

  // Keyboard: Enter and Space copy too.
  for (const key of ["Enter", " "]) {
    const n = await page.evaluate(() => window.__copies.length);
    await button.focus();
    await page.keyboard.press(key);
    await page.waitForFunction((n) => window.__copies.length > n, n);
    await page.locator(".lobby-code:not([data-copied])").waitFor({ timeout: 2500 });
  }

  // A blocked clipboard keeps today's fallback, now with the join link: a field, focused and selected.
  await page.evaluate(() => { window.__blocked = true; });
  await button.click();
  const field = page.getByRole("textbox", { name: "Join link" });
  await field.waitFor();
  const fb = await field.evaluate((el) => ({ value: el.value, focused: document.activeElement === el, selected: el.selectionStart === 0 && el.selectionEnd === el.value.length, live: document.querySelector('[data-testid="copy-status"]').textContent }));
  assert.deepEqual(fb, { value: want.href, focused: true, selected: true, live: "Select and copy" }, `${tag}: blocked clipboard shows the join link to copy by hand`);
  assert.equal(await page.locator(".lobby-code[data-copied]").count(), 0, `${tag}: no "Copied" when the copy failed`);
  await page.evaluate(() => { window.__blocked = false; });
  await button.click();
  await page.locator(".lobby-code[data-copied]").waitFor();
  assert.equal(await field.count(), 0, `${tag}: a working copy closes the fallback`);
  await page.locator(".lobby-code:not([data-copied])").waitFor({ timeout: 2500 });
}

// #3334: Invite opens the share sheet with the join link. Closing the sheet says nothing. Without a sheet, or when it can't
// open, the link is copied and "Link copied" shows for 2 s in the button's own box.
async function invites(page, guest, tag, code) {
  const button = page.getByRole("button", { name: "Invite", exact: true });
  if (page.viewportSize().width <= 340) {
    // 320x568: the host's switch and the code fill the header, so only a guest sees Invite. The code still copies the link.
    assert.equal(await button.count(), 0, `${tag}: the host has no Invite where a second header row would make the card scroll`);
    const old = guest.viewportSize(), row = (s) => box(guest, s);
    await guest.setViewportSize(page.viewportSize());
    await guest.waitForTimeout(100);
    const [b, c, n, h] = [await row(".lobby-invite"), await row(".lobby-code"), await row(".lobby-numbers"), await row(".lobby-header")];
    assert.ok(b.w >= 44 && b.h >= 44 && b.x >= c.right && n.x >= b.right + 7.5 && Math.abs(n.y + n.h / 2 - (b.y + b.h / 2)) <= 0.5 && h.h === 44, `${tag}: a guest has Invite on one row with the code and Numbers ${JSON.stringify({ b, c, n, h })}`);
    await guest.setViewportSize(old);
    return;
  }
  const want = new URL(url);
  want.search = "";
  want.searchParams.set("code", code);
  want.searchParams.set("host", `ws://127.0.0.1:${hostPort}`);
  const at = async () => ({ button: await box(page, ".lobby-invite"), code: await box(page, ".lobby-code"), header: await box(page, ".lobby-header"), numbers: await box(page, ".lobby-numbers"), card: await box(page, ".lobby-layout-cover") });
  const rest = await at();
  const b = rest.button, view = page.viewportSize(), safe = insets ?? { top: 0, right: 0, bottom: 0, left: 0 };
  assert.ok(b.w >= 44 && b.h >= 44, `${tag}: Invite is a 44 px target (${b.w}x${b.h})`);
  assert.ok(b.x >= safe.left && b.y >= safe.top && b.right <= view.width - safe.right && b.bottom <= view.height - safe.bottom, `${tag}: Invite is inside the safe area ${JSON.stringify(b)}`);
  assert.ok(b.x >= rest.header.x - 0.5 && b.right <= rest.header.right + 0.5 && b.y >= rest.header.y - 0.5 && b.bottom <= rest.header.bottom + 0.5, `${tag}: Invite is inside its header ${JSON.stringify(rest)}`);
  near(b.x - rest.code.right, 8, `${tag}: Invite sits 8 px right of the code`);
  near(b.y, rest.code.y, `${tag}: Invite is on the code's row`);
  assert.ok(rest.numbers.x >= b.right + 7.5 || rest.numbers.y >= b.bottom - 0.5, `${tag}: Numbers is 8 px from Invite, or on its own row ${JSON.stringify(rest)}`);
  assert.ok(rest.numbers.bottom <= rest.header.bottom + 0.5 && rest.numbers.right <= rest.card.right + 0.5, `${tag}: Numbers is whole in the header ${JSON.stringify(rest)}`);
  const said = () => page.evaluate(() => ({ copies: window.__copies.length, shares: window.__shares.length, live: document.querySelector('[data-testid="copy-status"]').textContent, marked: document.querySelectorAll("[data-copied]").length, alerts: [...document.querySelectorAll('[role="alert"]')].map((a) => a.textContent).join(""), error: window.__emberisle.getState().error }));
  const share = (fail) => page.evaluate((name) => Object.defineProperty(navigator, "share", { configurable: true, value: name === "none" ? undefined : async (d) => {
    window.__shares.push(d);
    // "busy" is a sheet that stays open: the first call waits, and one made meanwhile is refused.
    if (name === "busy" && !window.__sheetOpen) return void (window.__sheetOpen = true);
    if (name) throw new DOMException("no", name === "busy" ? "InvalidStateError" : name);
  } }), fail);

  const before = await said();
  await button.click();
  await page.waitForFunction((n) => window.__shares.length > n, before.shares);
  assert.deepEqual(await page.evaluate((n) => window.__shares.slice(n), before.shares), [{ text: "Join my Emberisle table", url: want.href }], `${tag}: Invite opens the share sheet once, with the join link`);
  assert.deepEqual(await said(), { ...before, shares: before.shares + 1 }, `${tag}: a share copies nothing and says nothing`);

  await share("AbortError");
  await button.click();
  await page.waitForFunction((n) => window.__shares.length > n, before.shares + 1);
  await page.waitForTimeout(100);
  assert.deepEqual(await said(), { ...before, shares: before.shares + 2 }, `${tag}: closing the share sheet shows no error and copies nothing`);

  // The refusals don't depend on the size, so they run upright, sideways and on a computer; the plain copy runs at every size.
  const all = ["390x844", "844x390", "1440x900"].includes(tag);
  if (all) {
    // A double tap: the browser refuses the second while the first sheet is opening. Nothing is copied and nothing is said.
    await page.waitForTimeout(1000);
    await share("busy");
    await button.dblclick();
    await page.waitForFunction((n) => window.__shares.length > n, before.shares + 3);
    await page.waitForTimeout(100);
    assert.deepEqual(await said(), { ...before, shares: before.shares + 4 }, `${tag}: a double tap opens one share sheet, copies nothing and says nothing`);
    // A sheet that a browser never lets go of is not a dead button: a later tap copies.
    await page.waitForTimeout(1000);
  }
  for (const missing of all ? ["InvalidStateError", "NotAllowedError", "none"] : ["none"]) {
    await share(missing);
    const n = (await said()).copies;
    // Timed inside the page, so a slow round trip from this script on a busy machine doesn't count.
    await button.evaluate((el) => {
      window.__held = [];
      const seen = new MutationObserver(() => window.__held.push(performance.now()) === 2 && seen.disconnect());
      seen.observe(el, { attributeFilter: ["data-copied"] });
    });
    await button.click();
    await page.locator(".lobby-invite[data-copied]").waitFor();
    assert.equal(await page.evaluate(() => window.__copies.at(-1)), want.href, `${tag}: with no share sheet (${missing}), Invite copies the join link`);
    const on = await page.locator(".lobby-invite").evaluate((el) => {
      const [word, done] = el.children;
      const rg = document.createRange();
      rg.selectNodeContents(done);
      const t = rg.getBoundingClientRect(), b = el.getBoundingClientRect();
      return { word: getComputedStyle(word).opacity, done: getComputedStyle(done).opacity, text: done.textContent, inside: t.left >= b.left && t.right <= b.right && t.top >= b.top && t.bottom <= b.bottom };
    });
    assert.deepEqual(on, { word: "0", done: "1", text: "Link copied", inside: true }, `${tag}: "Link copied" shows whole in the button`);
    assert.equal((await said()).live, "Link copied", `${tag}: the live line says Link copied`);
    assert.equal(await page.locator(".lobby-code[data-copied]").count(), 0, `${tag}: the code button stays as it is`);
    assert.deepEqual(await at(), rest, `${tag}: nothing in the header moves`);
    await page.locator(".lobby-invite:not([data-copied])").waitFor({ timeout: 6000 });
    const held = await page.evaluate(() => Math.round(window.__held[1] - window.__held[0]));
    assert.ok(held >= 1900 && held <= 2700, `${tag}: "Link copied" shows for 2 s (${held} ms)`);
    assert.equal((await said()).copies, n + 1, `${tag}: one copy for one tap`);
  }
  await share("");
  // Play games keeps the whole header too, Numbers included.
  await page.getByRole("tab", { name: "Play games" }).click();
  await page.locator(".ly").waitFor();
  const games = await at();
  for (const part of ["button", "numbers"]) assert.ok(games[part].bottom <= games.header.bottom + 0.5 && games[part].right <= games.card.right + 0.5, `${tag}: Play games does not clip the header's ${part} ${JSON.stringify(games)}`);
  await page.getByRole("tab", { name: "Table", exact: true }).click();
  await page.getByTestId("lobby-players").waitFor();
}

// Table and Play games: a tablist of two words 8 px apart; the picked one has a 2 px ink underline (docs/design/calm-screens.md).
async function tabs(page, tag) {
  const list = page.getByRole("tablist", { name: "Lobby" });
  const table = list.getByRole("tab", { name: "Table", exact: true });
  const games = list.getByRole("tab", { name: "Play games" });
  assert.equal(await list.getByRole("tab").count(), 2, `${tag}: two lobby tabs`);
  const look = await list.evaluate((el) => [...el.children].map((t) => {
    const s = getComputedStyle(t), r = t.getBoundingClientRect();
    return { selected: t.getAttribute("aria-selected"), tabIndex: t.tabIndex, x: r.x, right: r.right, h: r.height, border: s.borderTopWidth, radius: s.borderTopLeftRadius, edge: s.borderTopColor, bg: s.backgroundColor, bar: s.backgroundImage, barAt: `${s.backgroundPosition} / ${s.backgroundSize}`, ink: s.color };
  }));
  assert.deepEqual(look.map((t) => [t.selected, t.tabIndex]), [["true", 0], ["false", -1]], `${tag}: Table is picked and only it is in the Tab order`);
  near(look[1].x - look[0].right, 8, `${tag}: the two tabs are 8 px apart`);
  for (const t of look) assert.ok(t.border === "1px" && t.radius === "0px" && t.edge === "rgba(0, 0, 0, 0)" && t.bg === "rgba(0, 0, 0, 0)" && t.h >= 44, `${tag}: each tab is a 44 px target with no box ${JSON.stringify(t)}`);
  assert.equal(look[0].ink, "rgb(38, 61, 60)", `${tag}: the picked tab's words are ink`);
  assert.ok(look[0].bar.includes(look[0].ink) && look[0].barAt === "50% 100% / calc(100% - 14px) 2px", `${tag}: the picked tab has a 2 px ink line along its foot, as wide as its words (${look[0].bar}, ${look[0].barAt})`);
  assert.ok(look[1].ink !== look[0].ink && look[1].bar === "none", `${tag}: the other tab is quieter and has no line`);

  // #3330: a held tab darkens, and the picked one keeps its line under the wash.
  const held = [];
  for (const tab of [table, games]) {
    await tab.hover();
    await page.mouse.down();
    await page.waitForFunction((el) => Number(getComputedStyle(el).getPropertyValue("--press")) === 0.12, await tab.elementHandle());
    held.push(await tab.evaluate((el) => ({ wash: getComputedStyle(el).boxShadow, bar: getComputedStyle(el).backgroundImage })));
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
  assert.ok(held.every((t) => /^rgba\(0, 0, 0, 0\.12\) .*inset$/.test(t.wash)), `${tag}: a held tab darkens ${JSON.stringify(held)}`);
  assert.ok(held[0].bar === look[0].bar && held[1].bar === "none", `${tag}: the line stays under the picked tab while it is held ${JSON.stringify(held)}`);

  const picked = () => list.evaluate((el) => [...el.children].map((t) => t.getAttribute("aria-selected") === "true" && document.activeElement === t && t.tabIndex === 0));
  await table.focus();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await picked(), [false, true], `${tag}: Right picks and focuses Play games`);
  await page.locator(".ly").waitFor();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await picked(), [true, false], `${tag}: Right from Play games comes back to Table`);
  await page.getByTestId("lobby-players").waitFor();
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await picked(), [false, true], `${tag}: Left from Table goes round to Play games`);
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await picked(), [true, false], `${tag}: Left picks Table`);
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "How to play", `${tag}: Tab leaves the tabs for How to play`);
  await games.click();
  await page.locator(".ly").waitFor();
  await table.click();
  await page.getByTestId("lobby-players").waitFor();
}

// Sideways phones: the header keeps to the left column and the chat (or Play games) runs from the top of the card.
async function sideways(page, tag) {
  const header = await box(page, ".lobby-header");
  const rules = await box(page, ".lobby-rules");
  const chat = await box(page, '[data-testid="lobby-chat"]');
  const players = await box(page, '[data-testid="lobby-players"]');
  near(header.x, rules.x, `${tag}: the header starts at the left column`);
  near(header.right, rules.right, `${tag}: the header keeps to the left column`);
  near(chat.y, header.y, `${tag}: the chat starts at the top of the card`);
  assert.ok(chat.x >= header.right + 8, `${tag}: the chat sits right of the header`);
  near(chat.bottom, players.bottom, `${tag}: the chat runs down to the end of the seats`);
  await page.getByRole("tab", { name: "Play games" }).click();
  near((await box(page, ".ly")).y, header.y, `${tag}: Play games also starts at the top of the card`);
  await page.getByRole("tab", { name: "Table", exact: true }).click();
  await page.getByTestId("lobby-players").waitFor();
  return { chat: `${chat.w.toFixed(0)}x${chat.h.toFixed(0)} at y ${chat.y.toFixed(0)}`, log: (await box(page, '[data-testid="chat-log"]')).h };
}

try {
  rooms = mkdtempSync(path.join(tmpdir(), "emberisle-1430-rooms-"));
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: new URL("../server/", import.meta.url),
    env: { ...process.env, PORT: "0", ROOMS_DIR: rooms, PROFILES_DIR: path.join(rooms, "profiles"), RESULTS_DIR: `${rooms}/results`, OPEN_CAP: "100" },
  });
  hostPort = await waitForHostPort(host);
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${hostPort}`;
  browser = await chromium.launch({
    paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  async function lobbySize(width, height) {
    const tag = `${width}x${height}`;
    const page = await client("Jarrod", { width, height });
    await page.evaluate(() => window.__emberisle.getState().hostTable());
    await page.getByTestId("lobby-card").waitFor();
    const code = await page.evaluate(() => window.__emberisle.getState().code);
    const guest = await client("Josh", { width: 390, height: 844 });
    await guest.evaluate((c) => window.__emberisle.getState().joinTable(c), code);
    await guest.getByTestId("lobby-card").waitFor();
    await page.waitForFunction(() => window.__emberisle.getState().seats.length === 2);
    await page.evaluate(() => document.fonts.ready);
    await copies(page, tag, code);
    await invites(page, guest, tag, code);
    await tabs(page, tag);
    if (height < 600 && width > height) {
      const m = await sideways(page, tag);
      console.log(`ok  ${tag}: chat ${m.chat}, log ${m.log} px; header in the left column`);
    } else {
      const header = await box(page, ".lobby-header");
      const rules = await box(page, ".lobby-rules");
      near(header.w, rules.w, `${tag}: upright and wide, the header row keeps the full width`);
    }
    // The guest's code copies the same way.
    await guest.locator(".lobby-code").click();
    await guest.locator(".lobby-code[data-copied]").waitFor();
    assert.ok((await guest.evaluate(() => window.__copies.at(-1))).includes(`?code=${code}`), `${tag}: the guest copies the join link too`);
    console.log(`ok  ${tag}: one code button, join link copied, "Copied" in place, fallback, tabs and keys`);
    await guest.context().close();
    await page.context().close();
  
  }
  for (const [width, height] of [[390, 844], [320, 568], [844, 390], [667, 375], [1280, 720], [1440, 900]]) {
    await lobbySize(width, height);
  }
  // #2700: the Duo, the SE-class sideways phone and their safe areas, each size once through the same function.
  for (const [width, height, edge] of [
    [890, 626, { top: 0, right: 0, bottom: 20, left: 0 }],
    [626, 890, { top: 0, right: 0, bottom: 20, left: 0 }],
    [678, 466, { top: 44, right: 0, bottom: 20, left: 0 }],
    [466, 678, { top: 0, right: 44, bottom: 20, left: 0 }],
    [568, 320, { top: 0, right: 0, bottom: 0, left: 0 }],
  ]) {
    insets = edge;
    await lobbySize(width, height);
  }
  insets = null;

  // With motion on, the swap is a fade; with reduced motion it is instant.
  const moving = await client("Jarrod", { width: 390, height: 844 }, { motion: "no-preference" });
  await moving.evaluate(() => window.__emberisle.getState().hostTable());
  await moving.getByTestId("lobby-card").waitFor();
  const fade = await moving.locator(".lobby-code > span").evaluateAll((spans) => spans.map((s) => [getComputedStyle(s).transitionProperty, getComputedStyle(s).transitionDuration]));
  assert.deepEqual(fade, [["opacity", "0.2s"], ["opacity", "0.2s"]], "motion on: the code and \"Copied\" cross-fade over 200 ms");
  // The tap starts a real opacity transition on the code, its icon and "Copied", read the moment "Copied" is set (frame timing in headless
  // Chromium is too coarse to sample a 200 ms fade).
  const faded = await moving.locator(".lobby-code").evaluate((button) => new Promise((resolve) => {
    new MutationObserver((_, observer) => {
      if (!button.hasAttribute("data-copied")) return;
      observer.disconnect();
      const fades = (el) => { getComputedStyle(el).opacity; return el.getAnimations().map((a) => [a.transitionProperty, a.effect.getTiming().duration]); };
      resolve({ words: [...button.querySelectorAll(":scope > span")].map(fades), icon: fades(button.querySelector(":scope > .lobby-copy")) });
    }).observe(button, { attributes: true });
    button.click();
  }));
  // The copy icon, the one <i> between them, fades with the code.
  assert.deepEqual(faded.icon, [["opacity", 200]], `motion on: the copy icon starts the same fade ${JSON.stringify(faded)}`);
  const running = faded.words;
  assert.deepEqual(running, [[["opacity", 200]], [["opacity", 200]]], `motion on: the code and "Copied" each start a 200 ms opacity fade ${JSON.stringify(running)}`);
  await moving.waitForFunction(() => [...document.querySelector(".lobby-code").children].every((s) => s.getAnimations().length === 0));
  assert.deepEqual(await moving.locator(".lobby-code > span").evaluateAll((spans) => spans.map((s) => getComputedStyle(s).opacity)), ["0", "1"], "motion on: the fade ends on \"Copied\"");
  await moving.context().close();
  const still = await client("Jarrod", { width: 390, height: 844 });
  await still.evaluate(() => window.__emberisle.getState().hostTable());
  await still.getByTestId("lobby-card").waitFor();
  assert.deepEqual(await still.locator(".lobby-code > span").evaluateAll((spans) => spans.map((s) => getComputedStyle(s).transitionDuration)), ["0s", "0s"], "reduced motion: no fade");
  await still.context().close();
  console.log("ok  motion: a 200 ms cross-fade, none with reduced motion");

  assert.deepEqual(errors, [], "zero browser errors");
  console.log("lobby-code-copy-prove: ok; real host, two clients, eleven viewports; zero browser errors");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (vite) await vite.close().catch(() => {});
  if (host && host.exitCode === null && host.signalCode === null) {
    const exited = new Promise((resolve) => host.once("exit", resolve));
    host.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 2000))]);
    if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
  }
  if (rooms) rmSync(rooms, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
