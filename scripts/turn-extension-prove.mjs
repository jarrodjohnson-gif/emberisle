// Two actual tabs use the host vote, observe its shared deadline, and retain it after an action/reload.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { createExpandedGame } from "../src/lib/game/expanded.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-vote-ui-"));
const code = "XVAA";
let game = createGame({ humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0, seed: 11 });
while (game.phase !== "roll") {
  const next = applyAction(game, game.current, chooseBotAction(game, game.current));
  assert.ifError(next.error);
  game = next.state;
}
game.current = "p0";
game.phase = "main";
game.turn = 7;
game.players.sort((a, b) => a.id.localeCompare(b.id));
game.players[0].resources = { timber: 8, grain: 0, ore: 0, clay: 0, wool: 0 };
const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `ui-${p.id}` }));
writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now() }));
const secondCode = "XVAB";
writeFileSync(path.join(dir, `${secondCode}.json`), JSON.stringify({ code: secondCode, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now() }));
// #2909: the third seat on turn, so its card is past the end of a narrowed strip.
const thirdCode = "XVAC";
writeFileSync(path.join(dir, `${thirdCode}.json`), JSON.stringify({ code: thirdCode, host: "s0", next: 3, chat: [], chatSeq: 0, game: { ...game, current: "p2", players: game.players.map((p, i) => (i === 2 ? { ...p, resources: game.players[0].resources } : p)) }, seats, shape: 2, savedAt: Date.now() }));
// #2940: a long name on turn, for the last-30-s button beside the seat rail.
const fourthCode = "XVAD";
writeFileSync(path.join(dir, `${fourthCode}.json`), JSON.stringify({ code: fourthCode, host: "s0", next: 3, chat: [], chatSeq: 0, game: { ...game, players: game.players.map((p, i) => (i === 0 ? { ...p, name: "Bartholomew Wax" } : p)) }, seats: seats.map((s, i) => (i === 0 ? { ...s, name: "Bartholomew Wax" } : s)), shape: 2, savedAt: Date.now() }));
let host, vite, browser;
const errors = [];
let hostErrors = "";
const until = async (check, label, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error(`timed out: ${label}; ${hostErrors}`);
};
const view = (page) => page.evaluate(() => {
  const s = window.__emberisle.getState();
  return { deadline: s.turnTimer?.deadline, serverNow: s.turnTimer?.host, extension: s.net?.getTurnExtension(), current: s.state?.current, seq: s.state?.seq };
});
async function boardFit(page, label) {
  await page.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: 30000 });
  const fit = await page.evaluate(() => {
    const isle = window.__isle;
    const hole = isle.insets();
    const live = isle.liveInsets();
    const overflow = ["top", "right", "bottom", "left"].filter((k) => live[k] > hole[k] + 0.5);
    const corners = window.__emberisle.getState().state.vertices.filter((v) => {
      const p = isle.screenOf(v.id);
      return Math.min(p.x - hole.left, innerWidth - hole.right - p.x, p.y - hole.top, innerHeight - hole.bottom - p.y) < -0.5;
    }).map((v) => v.id);
    return { overflow, corners, hole, live };
  });
  console.log(`fit ${label}: ${JSON.stringify(fit)}`);
  assert.deepEqual({ overflow: fit.overflow, corners: fit.corners }, { overflow: [], corners: [] }, "vote keeps the declared board hole and island fit");
  return fit;
}
async function phoneRow(page, label) {
  const geometry = await page.evaluate(() => {
    const root = document.querySelector('[data-testid="turn-extension-ask"], [data-testid="turn-extension-vote"]');
    const r = root.getBoundingClientRect();
    const row = root.parentElement.getBoundingClientRect();
    const hand = document.querySelector('[data-testid="hand-dock"]').getBoundingClientRect();
    const buttons = (root.matches("button") ? [root] : [...root.querySelectorAll("button")]).map((button) => {
      const b = button.getBoundingClientRect();
      return { width: b.width, height: b.height, hit: button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) };
    });
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: innerWidth, height: innerHeight, gap: hand.top - row.bottom, buttons };
  });
  assert(geometry.left >= 0 && geometry.right <= geometry.width && geometry.top >= 47 && geometry.bottom <= geometry.height - 34, `${label}: ${JSON.stringify(geometry)}`);
  assert(geometry.gap >= 4, `${label} preserves the phone stack's 4px gap: ${JSON.stringify(geometry)}`);
  for (const button of geometry.buttons) assert(button.width >= 44 && button.height >= 44 && button.hit, `${label}: ${JSON.stringify(geometry)}`);
  console.log(`phone ${label}: ${JSON.stringify(geometry)}`);
}
async function desktopHeader(page, label) {
  await page.waitForFunction(() => document.querySelector('header [data-testid="turn-countdown"]') && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  const geometry = await page.evaluate(() => {
    const issues = [];
    // #1539: the status line sits in the tray's top line on desktop too; the countdown and the vote stay in the header.
    const instruction = document.querySelector('[data-hud-stack] [data-testid="turn-banner"]');
    const text = document.createRange();
    text.selectNodeContents(instruction);
    const box = instruction.getBoundingClientRect();
    const ink = text.getBoundingClientRect();
    if (getComputedStyle(instruction).textOverflow === "ellipsis" || instruction.scrollWidth > instruction.clientWidth || ink.left < box.left || ink.right > box.right || ink.top < box.top || ink.bottom > box.bottom) issues.push("instruction clipped");
    const nodes = [instruction, ...document.querySelectorAll('[data-testid="turn-countdown"], [data-testid="turn-extension-ask"], [data-testid="turn-extension-vote"]')];
    const overlaps = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
    const blockers = [...document.querySelectorAll('[data-testid^="rail-"], section[aria-label="Table chat"]')].map((el) => el.getBoundingClientRect());
    for (const [i, el] of nodes.entries()) {
      const r = el.getBoundingClientRect();
      const name = el.getAttribute("data-testid");
      if (!el.closest(el === instruction ? "[data-hud-stack]" : "header")) issues.push(`${name} left ${el === instruction ? "the tray" : "header"}`);
      if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) issues.push(`${name} outside viewport`);
      if (nodes.slice(i + 1).some((other) => overlaps(r, other.getBoundingClientRect()))) issues.push(`${name} overlaps another header item`);
      if (blockers.some((other) => overlaps(r, other))) issues.push(`${name} overlaps seats or chat`);
    }
    for (const el of document.querySelectorAll('[data-testid="turn-countdown"], [data-testid="turn-extension-vote"] button, [data-testid="turn-extension-ask"]')) {
      const r = el.getBoundingClientRect();
      for (const [x, y] of [[r.left + 10, r.top + 10], [r.right - 10, r.top + 10], [r.left + 10, r.bottom - 10], [r.right - 10, r.bottom - 10], [r.x + r.width / 2, r.y + r.height / 2]]) {
        if (!el.contains(document.elementFromPoint(x, y))) issues.push(`${el.getAttribute("data-testid") ?? el.textContent} covered`);
      }
    }
    const bottom = window.__isle.liveInsets().bottom;
    if (bottom > 226) issues.push(`bottom ${bottom} exceeds 226`);
    if (document.querySelectorAll('[data-testid="turn-countdown"]').length !== 1 || document.querySelectorAll('[data-testid="turn-countdown-live"]').length !== 1) issues.push("duplicate countdown owner");
    return { issues, bottom, instruction: instruction.textContent };
  });
  assert.deepEqual(geometry.issues, [], `${label}: ${JSON.stringify(geometry)}`);
  console.log(`header ${label}: ${JSON.stringify(geometry)}`);
}
async function headerWithChat(page, label) {
  await desktopHeader(page, `${label}, chat closed`);
  await page.getByRole("button", { name: /^Open chat/ }).click();
  await page.locator('section[aria-label="Table chat"]').waitFor();
  await desktopHeader(page, `${label}, chat open`);
  await page.getByRole("button", { name: "Close chat" }).click();
  await page.locator('section[aria-label="Table chat"]').waitFor({ state: "hidden" });
}
try {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], { cwd: new URL("../server/", import.meta.url), env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, TURN_MS: "25000", TURN_VOTE_MS: "120000", GRACE_MS: "120000", HOLD_MS: "180000", ACT_CAP: "1000", ACT_RATE: "1000" } });
  host.stderr.on("data", (d) => { hostErrors += d; });
  const port = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
    host.on("exit", (c) => reject(new Error(`host exited ${c}: ${hostErrors}`)));
  });
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${port}`;
  browser = await chromium.launch({ paintBoard: false });
  const tabs = [];
  for (const [i, viewport] of [{ width: 1280, height: 720 }, { width: 390, height: 844 }].entries()) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce" });
    page.on("pageerror", (e) => errors.push(String(e)));
    if (i === 1) await (await page.context().newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 47, right: 0, bottom: 34, left: 0 } });
    await page.addInitScript(({ code, secret }) => {
      if (!localStorage.getItem("emberisle-seat")) {
        localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
        localStorage.setItem("emberisle-seat-live", code);
      }
      HTMLMediaElement.prototype.play = () => Promise.resolve();
      // #2259: a test can move this tab's clock back (window.__shift, ms) so the ask shows as the quiet link, not the last-30-s button.
      const now = Date.now.bind(Date);
      Date.now = () => now() + (window.__shift ?? 0);
    }, { code, secret: `ui-p${i}` });
    await page.goto(url);
    await page.getByTestId("turn-extension-ask").waitFor({ timeout: 30000 });
    tabs.push(page);
  }
  const [a, b] = tabs;
  let initial = await view(a);
  assert.equal(initial.extension.target, "p0");
  assert.equal(await a.getByTestId("turn-extension-ask").textContent(), "Ask for more time");
  assert.equal(await b.getByTestId("turn-extension-ask").textContent(), "Give Ember more time");
  await headerWithChat(a, "timed player, vote hidden");
  mkdirSync("test-results", { recursive: true });
  await a.screenshot({ path: "test-results/turn-extension-desktop-vote-hidden.png" });
  await boardFit(b, "phone ballot hidden");
  await phoneRow(b, "ballot hidden");
  await b.screenshot({ path: "test-results/turn-extension-phone-hidden.png" });
  // #2259: at larger text the "Give Ember more time" link wraps instead of being cut, and stays at least 44 x 44.
  await b.evaluate(() => { window.__shift = -60000; });
  await b.waitForFunction(() => document.querySelector('[data-testid="turn-extension-ask"]')?.getAttribute("data-quiet") === "true");
  for (const [width, height] of [[375, 667], [667, 375], [320, 568], [568, 320]]) {
    await b.setViewportSize({ width, height });
    for (const scale of [1, 1.5, 2]) {
      await b.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * scale);
      await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
      // A state push can refresh the clock skew and cancel the shift, which would show the last-30-s button instead of the quiet link. Re-apply it, then fail clearly if the link still is not quiet.
      for (let tries = 0; tries < 3 && await b.getByTestId("turn-extension-ask").getAttribute("data-quiet") !== "true"; tries++) {
        await b.evaluate(() => { window.__shift = -60000; });
        await b.waitForFunction(() => document.querySelector('[data-testid="turn-extension-ask"]')?.getAttribute("data-quiet") === "true", null, { timeout: 1000 }).catch(() => {});
      }
      assert.equal(await b.getByTestId("turn-extension-ask").getAttribute("data-quiet"), "true", `${width}x${height} ${scale * 100}%: the quiet link shows before it is measured`);
      const ask = await b.getByTestId("turn-extension-ask").evaluate((el) => { const r = el.getBoundingClientRect(); return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, width: r.width, height: r.height, bottom: r.bottom, innerHeight }; });
      const label = `${width}x${height} ${scale * 100}%`;
      console.log(`ask ${label}: ${JSON.stringify(ask)}`);
      if (scale > 1) assert(ask.scrollWidth <= ask.clientWidth && ask.width >= 44 && ask.height >= 44, `${label}: ask link is not cut: ${JSON.stringify(ask)}`);
      // At every size and text size, 100% too: whole, a full target, on screen, and under nothing (the tray scrolls and could hide it).
      // Read in one go, once the layout has turned with the screen: a turn replaces the link, and a link on its way out measures 0.
      await b.waitForFunction(() => document.querySelector(".hud-stack")?.classList.contains("hud-col") == innerWidth > innerHeight);
      const seen = await b.evaluate(() => {
        const el = document.querySelector('[data-testid="turn-extension-ask"]');
        const r = el.getBoundingClientRect();
        const points = [[r.left + 4, r.top + 4], [r.right - 4, r.top + 4], [r.left + 4, r.bottom - 4], [r.right - 4, r.bottom - 4], [r.x + r.width / 2, r.y + r.height / 2]];
        return { cut: el.scrollWidth > el.clientWidth, width: r.width, height: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom, innerWidth, innerHeight, hit: points.filter(([x, y]) => el.contains(document.elementFromPoint(x, y))).length };
      });
      assert(!seen.cut && seen.width >= 44 && seen.height >= 44 && seen.left >= 0 && seen.top >= 0 && seen.right <= seen.innerWidth && seen.bottom <= seen.innerHeight && seen.hit === 5, `${label}: the quiet link is whole and on screen: ${JSON.stringify(seen)}`);
    }
  }
  await b.evaluate(() => { document.documentElement.style.fontSize = ""; window.__shift = 0; });
  // #2259: at 100% the last-30-s button shares its line with the countdown chip; measure that it does not wrap taller or leave the screen.
  await b.waitForFunction(() => document.querySelector('[data-testid="turn-extension-ask"]')?.getAttribute("data-quiet") !== "true");
  for (const [width, height] of [[375, 667], [667, 375], [320, 568], [568, 320]]) {
    await b.setViewportSize({ width, height });
    await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
    // The sideways column (172 px wide at 375) belongs to landscape only; a slow runner can still show it for a frame after the resize.
    await b.waitForFunction(() => document.querySelector(".hud-stack")?.classList.contains("hud-col") == innerWidth > innerHeight);
    const short = await b.getByTestId("turn-extension-ask").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const row = el.parentElement.getBoundingClientRect();
      const chip = document.querySelector('[data-testid="turn-countdown"]')?.getBoundingClientRect();
      return { lines: Math.round(r.height / parseFloat(getComputedStyle(el).lineHeight)), button: { width: r.width, height: r.height, bottom: r.bottom }, row: { height: row.height }, chip: chip && { left: chip.left, right: chip.right }, innerWidth, innerHeight, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
    });
    console.log(`last-30-s ask ${width}x${height} 100%: ${JSON.stringify(short)}`);
    assert(short.scrollWidth <= short.clientWidth && short.button.bottom <= short.innerHeight && short.button.width >= 44 && short.button.height >= 44 && short.row.height <= 44.5, `${width}x${height} 100%: last-30-s button fits: ${JSON.stringify(short)}`);
  }
  await b.setViewportSize({ width: 390, height: 844 });
  await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  // #2259: the size checks above spend about 10 s of Ember's 25 s window on a slow runner, and the turn then timed out
  // before the Yes click below. One accepted action restarts the window (checked below as "later actions get the normal
  // 25-second window"), so the vote runs in a full window as it did before; the baseline is taken after it.
  await a.evaluate(() => window.__emberisle.getState().net.act({ type: "bankTrade", give: "timber", want: "grain" }));
  await until(async () => (await view(a)).seq > initial.seq, "accepted bank trade before the vote");
  await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  initial = await view(a);
  assert(initial.deadline > initial.serverNow + 24000, `the vote starts in a fresh 25-second window: ${JSON.stringify(initial)}`);
  await a.getByTestId("turn-extension-ask").click();
  await Promise.all(tabs.map((p) => p.getByTestId("turn-extension-vote").waitFor()));
  assert.equal(await a.getByRole("button", { name: "Yes, more time" }).count(), 0, "target cannot vote");
  // The default 15 s vote can lapse on a slow runner during the size measurements below, so the vote runs 120 s here and the order is checked while it is fresh.
  // #1449 item 8: the confirming answer is last, as in the trade offer.
  assert.deepEqual(await b.getByTestId("turn-extension-vote").locator("button").allTextContents(), ["No", "Yes"], "vote reads No, then Yes");
  await headerWithChat(a, "timed player, vote shown");
  await a.screenshot({ path: "test-results/turn-extension-desktop-vote.png" });
  const pending = await view(b);
  assert.deepEqual(pending.extension.vote.voters, ["p1"], "away seat excluded");
  for (const [i, page] of tabs.entries()) {
    await boardFit(page, i);
    if (i === 1) await phoneRow(page, "ballot shown");
    const geometry = await page.getByTestId("turn-extension-vote").evaluate((el) => {
      const r = el.getBoundingClientRect();
      const buttons = [...el.querySelectorAll("button")].map((b) => {
        const box = b.getBoundingClientRect();
        return { height: box.height, width: box.width, hit: b.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
      });
      const canvas = document.querySelector("canvas")?.getBoundingClientRect();
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight, buttons, canvas: canvas && { width: canvas.width, height: canvas.height } };
    });
    assert(geometry.x >= 0 && geometry.y >= (i === 1 ? 47 : 0) && geometry.right <= geometry.width && geometry.bottom <= geometry.height - (i === 1 ? 34 : 0), JSON.stringify(geometry));
    assert(geometry.canvas?.width > 200 && geometry.canvas?.height > 200, "board remains visible");
    for (const button of geometry.buttons) assert(button.height >= 44 && button.width >= 44 && button.hit, JSON.stringify(geometry));
  }
  // #2258: at larger text the asker's name wraps to its own line, so it is never squeezed to nothing and No/Yes stay in the tray.
  for (const [width, height] of [[375, 667], [667, 375], [320, 568], [568, 320]]) {
    await b.setViewportSize({ width, height });
    for (const scale of [1, 1.5, 2]) {
      await b.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * scale);
      await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
      // The vote reads the root size on its 250 ms tick; wait for it to follow the change before measuring.
      await b.waitForFunction((big) => document.querySelector('[data-testid="turn-extension-vote"]')?.hasAttribute("data-big") === big, scale > 1);
      await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
      const row = await b.getByTestId("turn-extension-vote").evaluate((el) => {
        const name = el.querySelector("p");
        const tray = el.getBoundingClientRect();
        const buttons = [...el.querySelectorAll("button")].map((x) => x.getBoundingClientRect());
        return { name: { scrollWidth: name.scrollWidth, clientWidth: name.clientWidth }, tray: { left: tray.left, right: tray.right, width: tray.width }, buttons: buttons.map((r) => ({ left: r.left, right: r.right, top: r.top })) };
      });
      const label = `${width}x${height} ${scale * 100}%`;
      console.log(`vote ${label}: ${JSON.stringify(row)}`);
      // #2291: at 100% too the asker's name shows a few letters and No and Yes sit inside the tray (main shrank the name to 0 px and ran Yes past the tray at 568x320, where the countdown chip shares the line in the last 30 s).
      // The upright 320x568 tray still leaves the name 0 px wide at 100% (it needs a taller declared hole); No and Yes are inside it.
      if (scale == 1 && width == 568) assert(await b.getByTestId("turn-countdown").first().isVisible(), `${label}: the countdown chip shows beside the vote`);
      if (scale == 1) assert((width == 320 || row.name.clientWidth >= 24) && row.buttons.every((r) => r.left >= row.tray.left - 0.5 && r.right <= row.tray.right + 0.5) && row.buttons[0].top == row.buttons[1].top, `${label}: 100% name shows a few letters, No and Yes inside the tray on one row: ${JSON.stringify(row)}`);
      if (scale > 1) assert(row.name.clientWidth > 0 && row.name.scrollWidth <= row.name.clientWidth, `${label}: asker name is fully readable: ${JSON.stringify(row)}`);
      for (const r of row.buttons) if (scale > 1) assert(r.left >= row.tray.left - 0.5 && r.right <= row.tray.right + 0.5, `${label}: No and Yes inside the tray: ${JSON.stringify(row)}`);
    }
  }
  // #2304: the root size is compared as a number. As strings "9px" sorts above "16px" and "16.5px" below it.
  for (const [px, big] of [[9, false], [16, false], [16.5, true]]) {
    await b.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, px);
    await b.waitForFunction((big) => document.querySelector('[data-testid="turn-extension-vote"]')?.hasAttribute("data-big") === big, big, { timeout: 5000 });
  }
  // #2291: the asker's own row has no buttons, so the sideways line rule leaves it beside the countdown chip and its tray keeps the height it had.
  await a.setViewportSize({ width: 568, height: 320 });
  await a.waitForFunction(() => innerWidth === 568 && document.querySelector('[data-testid="turn-extension-vote"]'));
  assert.equal(await a.getByTestId("turn-extension-vote").locator("button").count(), 0, "asker row has no buttons");
  assert.notEqual(await a.getByTestId("turn-extension-vote").evaluate((el) => getComputedStyle(el).flexBasis), "100%", "asker row does not take the whole line");
  await a.setViewportSize({ width: 1280, height: 720 });
  await b.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await b.setViewportSize({ width: 390, height: 844 });
  await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  mkdirSync("test-results", { recursive: true });
  await b.screenshot({ path: "test-results/turn-extension-phone.png" });
  await a.screenshot({ path: "test-results/turn-extension-desktop.png" });
  // The desktop voter has two 44px controls, unlike the timed player's desktop row.
  await (await b.context().newCDPSession(b)).send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  await b.setViewportSize({ width: 1280, height: 720 });
  // The viewport event reaches React after setViewportSize resolves. Wait for its desktop HUD first.
  // #1539: the status line stays in the tray on both; the phone's seat strip going away marks the desktop HUD.
  await b.waitForFunction(() => innerWidth === 1280 && !document.querySelector('[data-testid="seat-strip"]') && document.querySelector('[data-hud-stack] [data-testid="turn-banner"]') && !document.querySelector(".hud-utilities"));
  await b.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  await headerWithChat(b, "desktop voter");
  const desktopVoter = await b.evaluate(() => {
    const hole = window.__isle.insets();
    const live = window.__isle.liveInsets();
    return { overflow: ["top", "right", "bottom", "left"].filter((k) => live[k] > hole[k] + 0.5), bottom: live.bottom, declared: hole.bottom };
  });
  assert.deepEqual(desktopVoter.overflow, [], `desktop voter fits: ${JSON.stringify(desktopVoter)}`);
  console.log(`desktop voter: ${JSON.stringify(desktopVoter)}`);
  await b.screenshot({ path: "test-results/turn-extension-desktop-voter.png" });
  // #2838: with a mouse and text above 16 px the header has room for one line; wrapped, the vote covered the top seat card.
  for (const [width, height] of [[956, 440], [1280, 720]]) {
    await b.setViewportSize({ width, height });
    await b.waitForFunction((w) => innerWidth === w && document.querySelector('header [data-testid="turn-extension-vote"]') && document.querySelector('[data-testid^="rail-"]'), width);
    for (const px of [16.5, 17, 24]) {
      await b.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, px);
      await b.waitForFunction(() => document.querySelector('[data-testid="turn-extension-vote"]')?.hasAttribute("data-big") && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
      const got = await b.getByTestId("turn-extension-vote").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const name = el.querySelector("p");
        const covered = [...document.querySelectorAll('[data-testid^="rail-"]')].filter((c) => {
          const s = c.getBoundingClientRect();
          return Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5;
        }).map((c) => c.getAttribute("data-testid"));
        const buttons = [...el.querySelectorAll("button")].map((x) => {
          const q = x.getBoundingClientRect();
          return { width: q.width, height: q.height, inside: q.left >= r.left - 0.5 && q.right <= r.right + 0.5 && q.top >= r.top - 0.5 && q.bottom <= r.bottom + 0.5, hit: x.contains(document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2)), whole: x.scrollWidth <= x.clientWidth };
        });
        // The countdown chip sits at the header slot's left and top edges, as it does with no vote open.
        const slot = el.parentElement.parentElement.getBoundingClientRect();
        const chip = el.parentElement.querySelector('[data-testid="turn-countdown"]')?.getBoundingClientRect();
        return { chip: chip && [chip.left - slot.left, chip.top - slot.top], row: [r.left, r.top, r.right, r.bottom].map(Math.round), seats: document.querySelectorAll('[data-testid^="rail-"]').length, covered, name: [name.scrollWidth, name.clientWidth], buttons };
      });
      const label = `${width}x${height} ${px}px`;
      console.log(`header vote ${label}: ${JSON.stringify(got)}`);
      assert(got.seats === 3 && got.covered.length === 0, `${label}: the vote row covers no seat card: ${JSON.stringify(got)}`);
      assert(got.chip && got.chip.every((d) => Math.abs(d) <= 1), `${label}: the countdown chip stays put: ${JSON.stringify(got)}`);
      assert(got.name[1] > 0 && got.name[0] <= got.name[1], `${label}: asker name sits right of the rail and reads in full: ${JSON.stringify(got)}`);
      assert(got.buttons.length === 2 && got.buttons.every((x) => x.width >= 44 && x.height >= 44 && x.inside && x.hit && x.whole), `${label}: No and Yes are whole: ${JSON.stringify(got)}`);
      await b.screenshot({ path: `test-results/vote-header-${label.replace(" ", "-")}.png` });
    }
  }
  // A long name wraps to a second line beside the countdown chip: the column must still start right of the seat rail.
  await b.setViewportSize({ width: 956, height: 440 });
  await b.waitForFunction(() => innerWidth === 956 && document.querySelector('[data-testid^="rail-"]'));
  await b.evaluate(() => { document.documentElement.style.fontSize = "24px"; });
  await b.waitForFunction(() => document.querySelector('[data-testid="turn-extension-vote"]')?.hasAttribute("data-big") && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide);
  const long = await b.getByTestId("turn-extension-vote").evaluate((el) => {
    const name = el.querySelector("p");
    const was = name.textContent;
    name.textContent = "WWWWWWWWWWWWWWWW +60s?"; // 16 wide letters, the longest name a seat can hold
    const r = el.getBoundingClientRect();
    const covered = [...document.querySelectorAll('[data-testid^="rail-"]')].filter((c) => {
      const s = c.getBoundingClientRect();
      return Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5;
    }).map((c) => c.getAttribute("data-testid"));
    const rail = Math.max(...[...document.querySelectorAll('[data-testid^="rail-"]')].map((c) => c.getBoundingClientRect().right));
    const got = { rail, row: [r.left, r.top, r.right, r.bottom].map(Math.round), covered, name: [name.scrollWidth, name.clientWidth] };
    name.textContent = was;
    return got;
  });
  console.log(`header vote long name 956x440 24px: ${JSON.stringify(long)}`);
  assert(long.covered.length === 0 && long.row[0] >= long.rail && long.name[0] <= long.name[1], `long name 956x440 24px: covers no seat card, sits right of the rail and reads in full: ${JSON.stringify(long)}`);
  // At 200% text a small window has no room for the column: the buttons must still be on screen with nothing over them. At
  // 844x390 the seat strip leaves the vote 32 px and No is under Open chat with or without this layout, so only Yes is held.
  for (const [width, height] of [[768, 440], [844, 390]]) {
    await b.setViewportSize({ width, height });
    await b.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    await b.waitForFunction((w) => innerWidth === w && document.querySelector('header [data-testid="turn-extension-vote"][data-big]') && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, width);
    const free = await b.getByTestId("turn-extension-vote").evaluate((el) => [...el.querySelectorAll("button")].map((x) => {
      const q = x.getBoundingClientRect();
      return q.left >= 0 && q.right <= innerWidth && q.top >= 0 && q.bottom <= innerHeight && x.contains(document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2));
    }));
    console.log(`header vote ${width}x${height} 32px: ${JSON.stringify(free)}`);
    assert(free.length === 2 && free[1] && (free[0] || width === 844), `${width}x${height} 32px: the vote buttons can be pressed: ${JSON.stringify(free)}`);
  }
  // #2885: beside the seat strip (a short window) the header slot was 32 px at 200% text: No was under Open chat and the name had no width.
  for (const [width, height] of [[844, 390], [768, 390]]) {
    await b.setViewportSize({ width, height });
    await b.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    await b.waitForFunction((w) => innerWidth === w && document.querySelector('header [data-testid="seat-strip"]') && document.querySelector('header [data-testid="turn-extension-vote"][data-big]') && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, width);
    // The strip learns it must scroll from a ResizeObserver, a frame after the resize.
    await b.waitForFunction(() => document.querySelector('[data-testid="seat-strip"] > [data-scroll]'));
    const got = await b.getByTestId("turn-extension-vote").evaluate((el) => {
      const name = el.querySelector("p");
      // 16 wide letters, the longest name a seat can hold, must read in full as well as this table's own.
      const read = () => ({ scroll: name.scrollWidth, client: name.clientWidth, height: name.scrollHeight - name.clientHeight });
      const own = read();
      const was = name.textContent;
      name.textContent = "WWWWWWWWWWWWWWWW +60s?";
      const long = read();
      name.textContent = was;
      const free = (x) => {
        const q = x.getBoundingClientRect();
        return q.left >= 0 && q.right <= innerWidth && q.top >= 0 && q.bottom <= innerHeight && q.width >= 44 && q.height >= 44 && [[q.x + q.width / 2, q.y + q.height / 2], [q.left + 8, q.y + q.height / 2], [q.right - 8, q.y + q.height / 2]].every(([px, py]) => x.contains(document.elementFromPoint(px, py)));
      };
      return { own, long, buttons: [...el.querySelectorAll("button")].map(free), header: [...document.querySelectorAll('header [data-testid="turn-countdown"], header button[aria-label^="Open chat"], header button[aria-label="Table menu"]')].map(free) };
    });
    console.log(`strip vote ${width}x${height} 32px: ${JSON.stringify(got)}`);
    assert(got.buttons.length === 2 && got.buttons.every(Boolean), `${width}x${height} 32px: No and Yes can both be pressed: ${JSON.stringify(got)}`);
    for (const n of [got.own, got.long]) assert(n.client > 0 && n.scroll <= n.client && n.height <= 0, `${width}x${height} 32px: the asker's name reads in full: ${JSON.stringify(got)}`);
    assert(got.header.length === 3 && got.header.every(Boolean), `${width}x${height} 32px: the chip, Open chat and the menu stay clear: ${JSON.stringify(got)}`);
    await b.screenshot({ path: `test-results/vote-strip-${width}x${height}-32px.png` });
  }
  await b.evaluate(() => { document.documentElement.style.fontSize = ""; });
  await b.setViewportSize({ width: 1280, height: 720 });
  await b.getByRole("button", { name: "Yes, more time" }).click();
  for (const page of tabs) {
    await page.getByTestId("turn-extension-result").filter({ hasText: "Ember gets 60 seconds more." }).waitFor();
    const state = await view(page);
    assert.equal(state.deadline, initial.deadline + 60000, "exact shared extension");
    assert.equal(await page.getByTestId("turn-countdown").count(), 0, "extended clock leaves urgent countdown range");
    assert.equal(await page.getByTestId("turn-extension-ask").count(), 0, "one request per turn");
  }
  await a.evaluate(() => window.__emberisle.getState().net.act({ type: "bankTrade", give: "timber", want: "grain" }));
  await until(async () => (await view(a)).seq > initial.seq, "accepted bank trade");
  const rearmed = await view(a);
  assert(rearmed.deadline <= rearmed.serverNow + 25000 && rearmed.deadline > rearmed.serverNow + 24000, `later actions get the normal 25-second window: ${JSON.stringify(rearmed)}`);
  assert(rearmed.extension.used, "the approved request remains spent after the action");
  await b.reload();
  await b.getByTestId("turn-extension-result").waitFor();
  assert.equal((await view(b)).deadline, rearmed.deadline, "reload retains host deadline");
  await a.evaluate(() => window.__emberisle.getState().net.act({ type: "endTurn" }));
  await until(async () => (await view(b)).current === "p1", "next turn");
  await b.getByTestId("turn-extension-ask").waitFor();
  await a.getByTestId("turn-extension-ask").click();
  await b.getByTestId("turn-extension-result").filter({ hasText: "Tide gets 60 seconds more." }).waitFor();
  assert.equal((await view(b)).extension.result.outcome, "passed", "requester auto yes");
  // A cancelled vote must not leave a result that hides the next turn's request button.
  for (const [i, page] of tabs.entries()) {
    await page.evaluate(({ code, secret }) => {
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
      localStorage.setItem("emberisle-seat-live", code);
    }, { code: secondCode, secret: `ui-p${i}` });
    await page.reload();
    await page.getByTestId("turn-extension-ask").waitFor();
  }
  await a.getByTestId("turn-extension-ask").click();
  await b.getByTestId("turn-extension-vote").waitFor();
  const cancelledId = (await view(b)).extension.vote.id;
  await a.evaluate(() => window.__emberisle.getState().net.act({ type: "endTurn" }));
  await until(async () => (await view(b)).current === "p1", "cancelled vote next turn");
  for (const page of tabs) {
    await page.getByTestId("turn-extension-ask").waitFor();
    assert.equal((await view(page)).extension.vote, null);
    assert.equal((await view(page)).extension.result, null);
  }
  await b.getByTestId("turn-extension-ask").click();
  await a.getByTestId("turn-extension-vote").waitFor();
  assert.notEqual((await view(a)).extension.vote.id, cancelledId);
  await a.getByRole("button", { name: "No", exact: true }).click();
  await b.getByTestId("turn-extension-result").filter({ hasText: "More time vote did not pass." }).waitFor();
  assert.equal(await b.getByTestId("turn-extension-ask").count(), 0, "failed vote consumes request");
  // #2909: beside the seat strip at large text the ask button sat under Open chat, and the opening vote pushed the seat on
  // turn out of the strip.
  const size = async (page, width, px) => {
    await page.setViewportSize({ width, height: 390 });
    await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, px);
    await page.waitForFunction((width) => innerWidth === width && document.querySelector('header [data-testid="seat-strip"]') && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, width);
    // The button reads the text size on its 250 ms tick. A build that never marks it goes on to fail the press check.
    await page.waitForFunction(() => document.querySelector('header [data-testid="turn-extension-ask"]')?.hasAttribute("data-big"), null, { timeout: 2000 }).catch(() => {});
    // The strip learns it must scroll from a ResizeObserver, a frame after the resize; until then its cards paint past it.
    await page.waitForFunction(() => {
      const strip = document.querySelector('[data-testid="seat-strip"]');
      return strip.firstElementChild.hasAttribute("data-scroll") || [...strip.querySelectorAll(".seat-card")].at(-1).getBoundingClientRect().right <= strip.getBoundingClientRect().right + 1;
    });
  };
  for (const [page, secret] of [[a, "ui-p2"], [b, "ui-p0"]]) {
    await page.evaluate(({ code, secret }) => {
      document.documentElement.style.fontSize = "";
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
      localStorage.setItem("emberisle-seat-live", code);
    }, { code: thirdCode, secret });
    await page.setViewportSize({ width: 844, height: 390 });
    await page.reload();
    await page.getByTestId("turn-extension-ask").waitFor();
  }
  // A second voter: with one, the asker's own yes passes the vote at once.
  const c = await browser.newPage({ viewport: { width: 844, height: 390 }, reducedMotion: "reduce" });
  c.on("pageerror", (e) => errors.push(String(e)));
  await c.addInitScript(({ code, secret }) => {
    localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
    localStorage.setItem("emberisle-seat-live", code);
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  }, { code: thirdCode, secret: "ui-p1" });
  await c.goto(url);
  await c.getByTestId("turn-extension-ask").waitFor();
  for (const width of [768, 844]) {
    for (const px of [24, 32]) {
      await size(b, width, px);
      const got = await b.getByTestId("turn-extension-ask").evaluate((el) => {
        const free = (x) => {
          const q = x.getBoundingClientRect();
          return q.left >= 0 && q.right <= innerWidth && q.top >= 0 && q.bottom <= innerHeight && q.width >= 44 && q.height >= 44 && [[q.x + q.width / 2, q.y + q.height / 2], [q.left + 8, q.y + q.height / 2], [q.right - 8, q.y + q.height / 2]].every(([px, py]) => x.contains(document.elementFromPoint(px, py)));
        };
        const read = () => ({ free: free(el), fits: el.scrollWidth <= el.clientWidth, header: [...document.querySelectorAll('header button[aria-label^="Open chat"], header button[aria-label="Table menu"]')].map(free) });
        const own = read();
        const was = el.textContent;
        el.textContent = "Give WWWWWWWWWWWWWWWW more time";
        const long = read();
        el.textContent = was;
        return { own, long };
      });
      console.log(`strip ask ${width}x390 ${px}px: ${JSON.stringify(got)}`);
      for (const n of [got.own, got.long]) assert(n.free && n.fits && n.header.length === 2 && n.header.every(Boolean), `${width}x390 ${px}px: the ask button, Open chat and the menu can all be pressed: ${JSON.stringify(got)}`);
      await b.screenshot({ path: `test-results/ask-strip-${width}x390-${px}px.png` });
    }
  }
  // A wider short window has room for the countdown chip and the button side by side, where the button was squeezed to a
  // letter or two a line and pushed Open chat down over the board.
  await size(b, 880, 24);
  const side = await b.getByTestId("turn-extension-ask").evaluate((el) => {
    const text = el.firstChild;
    const split = [...text.textContent.matchAll(/\S+/g)].filter((word) => {
      const range = document.createRange();
      range.setStart(text, word.index);
      range.setEnd(text, word.index + word[0].length);
      return range.getClientRects().length !== 1;
    }).map((word) => word[0]);
    const chip = document.querySelector('header [data-testid="turn-countdown"]');
    return { split, short: !el.hasAttribute("data-quiet") && !!chip, height: Math.round(el.getBoundingClientRect().height) };
  });
  console.log(`strip ask 880x390 24px, last 30 s: ${JSON.stringify(side)}`);
  assert(side.short && side.split.length === 0 && side.height <= 100, `880x390 24px: the last-30-s button keeps its words whole in two lines at most: ${JSON.stringify(side)}`);
  await b.screenshot({ path: "test-results/ask-strip-880x390-24px.png" });
  await size(a, 844, 32);
  await size(b, 844, 32);
  // The size checks spend much of the 25-second window; one accepted action restarts it.
  const before = await view(a);
  await a.evaluate(() => window.__emberisle.getState().net.act({ type: "bankTrade", give: "timber", want: "grain" }));
  await until(async () => (await view(b)).seq > before.seq, "accepted bank trade before the last vote");
  const inView = () => {
    const strip = document.querySelector('[data-testid="seat-strip"] > div').getBoundingClientRect();
    const card = document.querySelector('[data-testid="seat-strip"] .seat-turn').getBoundingClientRect();
    return { strip: [strip.left, strip.right].map(Math.round), card: [card.left, card.right].map(Math.round), ok: card.left >= strip.left - 1 && card.right <= strip.right + 1 };
  };
  await b.getByTestId("turn-extension-ask").click();
  for (const [page, who] of [[a, "seat on turn"], [b, "voter"]]) {
    await page.getByTestId("turn-extension-vote").waitFor();
    // The scroll follows a ResizeObserver, a frame after the vote is drawn.
    await page.waitForFunction((read) => new Function(`return (${read})()`)().ok, inView.toString(), { timeout: 5000 }).catch(() => {});
    const got = await page.evaluate(inView);
    console.log(`strip seat on turn, ${who}: ${JSON.stringify(got)}`);
    assert(got.ok, `${who}: the card of the player on turn stays in view when the vote opens: ${JSON.stringify(got)}`);
    await page.screenshot({ path: `test-results/vote-seat-${who.replaceAll(" ", "-")}-844x390-32px.png` });
  }
  // #2940: beside the seat rail at 200% text the countdown chip squeezed the last-30-s button narrower than the name in it.
  for (const [page, secret] of [[a, "ui-p0"], [b, "ui-p1"]]) {
    await page.evaluate(({ code, secret }) => {
      document.documentElement.style.fontSize = "";
      localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
      localStorage.setItem("emberisle-seat-live", code);
    }, { code: fourthCode, secret });
    await page.setViewportSize({ width: 800, height: 600 });
    await page.reload();
    await page.getByTestId("turn-extension-ask").waitFor();
  }
  for (const width of [800, 768]) {
    await b.setViewportSize({ width, height: 600 });
    await b.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    await b.waitForFunction((width) => innerWidth === width && document.querySelector('header [data-testid="turn-countdown"] + [data-testid="turn-extension-ask"][data-big]:not([data-quiet])') && document.querySelector('[data-testid^="rail-"]') && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, width);
    const got = await b.getByTestId("turn-extension-ask").evaluate((el) => {
      const free = (x) => {
        const q = x.getBoundingClientRect();
        return q.left >= 0 && q.right <= innerWidth && q.top >= 0 && q.bottom <= innerHeight && q.width >= 44 && q.height >= 44 && [[q.x + q.width / 2, q.y + q.height / 2], [q.left + 8, q.y + q.height / 2], [q.right - 8, q.y + q.height / 2]].every(([px, py]) => x.contains(document.elementFromPoint(px, py)));
      };
      const read = () => {
        const r = el.getBoundingClientRect();
        const chip = document.querySelector('header [data-testid="turn-countdown"]');
        const covered = [...document.querySelectorAll('[data-testid^="rail-"]')].filter((c) => {
          const s = c.getBoundingClientRect();
          return Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5;
        }).map((c) => c.getAttribute("data-testid"));
        return { free: free(el), fits: el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight, chip: chip.scrollWidth <= chip.clientWidth, covered, header: [chip, ...document.querySelectorAll('header button[aria-label^="Open chat"], header button[aria-label="Table menu"]')].map(free) };
      };
      const text = el.firstChild;
      const split = [...text.textContent.matchAll(/\S+/g)].filter((word) => {
        const range = document.createRange();
        range.setStart(text, word.index);
        range.setEnd(text, word.index + word[0].length);
        return range.getClientRects().length !== 1;
      }).map((word) => word[0]);
      const own = read();
      const was = text.nodeValue;
      text.nodeValue = "Give WWWWWWWWWWWWWWWW more time"; // the longest name a seat can hold
      const long = read();
      text.nodeValue = was;
      return { label: was, split, own, long };
    });
    console.log(`rail ask ${width}x600 32px: ${JSON.stringify(got)}`);
    assert(got.label === "Give Bartholomew Wax more time" && got.split.length === 0, `${width}x600 32px: the button keeps its words whole: ${JSON.stringify(got)}`);
    for (const n of [got.own, got.long]) assert(n.free && n.fits && n.chip && n.covered.length === 0 && n.header.length === 3 && n.header.every(Boolean), `${width}x600 32px: the whole label is inside the button, with the chip, Open chat, the menu and the seat cards clear: ${JSON.stringify(got)}`);
    await b.screenshot({ path: `test-results/ask-rail-${width}x600-32px.png` });
  }
  // #2979: in a phone's tray a long name at large text ran the seconds off the countdown chip, or spilled out of the button.
  await b.close(); // the phone page below takes its seat
  const phone = await browser.newContext({ viewport: { width: 956, height: 440 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" });
  const d = await phone.newPage();
  d.on("pageerror", (e) => errors.push(String(e)));
  await d.addInitScript(({ code, secret }) => {
    localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
    localStorage.setItem("emberisle-seat-live", code);
    localStorage.setItem("emberisle-first-game-coach", '"done"');
  }, { code: fourthCode, secret: "ui-p1" });
  await d.goto(url);
  await d.getByTestId("turn-extension-ask").waitFor();
  const last = await view(a);
  await a.evaluate(() => window.__emberisle.getState().net.act({ type: "bankTrade", give: "timber", want: "grain" }));
  await until(async () => (await view(d)).seq > last.seq, "accepted bank trade before the phone tray checks");
  for (const [width, height, px] of [[956, 440, 32], [390, 844, 32], [440, 956, 24]]) {
    await d.setViewportSize({ width, height });
    await d.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, px);
    await d.waitForFunction(([width, height]) => innerWidth === width && document.querySelector(".hud-stack")?.classList.contains("hud-col") === width > height && document.querySelector('.hud-tray [data-testid="turn-countdown"]') && document.querySelector('.hud-tray [data-testid="turn-extension-ask"][data-big]:not([data-quiet])'), [width, height]);
    const got = await d.getByTestId("turn-extension-ask").evaluate((el) => {
      const chip = document.querySelector('.hud-tray [data-testid="turn-countdown"]');
      const tray = document.querySelector(".hud-tray").getBoundingClientRect();
      const inside = (x) => { const r = x.getBoundingClientRect(); return r.left >= tray.left - 0.5 && r.right <= tray.right + 0.5 && x.scrollWidth <= x.clientWidth; };
      const split = (x) => {
        const walk = document.createTreeWalker(x, NodeFilter.SHOW_TEXT);
        const text = document.createRange();
        const words = [];
        const nodes = [];
        while (walk.nextNode()) nodes.push(walk.currentNode);
        const all = nodes.map((n) => n.nodeValue).join("");
        const at = (i) => { for (const n of nodes) { if (i <= n.nodeValue.length) return [n, i]; i -= n.nodeValue.length; } };
        for (const word of all.matchAll(/\S+/g)) {
          text.setStart(...at(word.index));
          text.setEnd(...at(word.index + word[0].length));
          if (new Set([...text.getClientRects()].filter((r) => r.width).map((r) => Math.round(r.top))).size !== 1) words.push(word[0]);
        }
        return words;
      };
      return { chip: chip.textContent, label: el.textContent, chipInside: inside(chip), buttonInside: inside(el) && el.scrollHeight <= el.clientHeight, split: [...split(chip), ...split(el)] };
    });
    const label = `${width}x${height} ${px}px`;
    console.log(`phone tray ${label}: ${JSON.stringify(got)}`);
    assert(/^Bartholomew Wax: 0:\d\d$/.test(got.chip) && got.label === "Give Bartholomew Wax more time" && got.chipInside && got.buttonInside && got.split.length === 0, `${label}: the chip with its seconds and the button's label are whole: ${JSON.stringify(got)}`);
    await d.screenshot({ path: `test-results/ask-tray-${width}x${height}-${px}px.png` });
  }
  await phone.close();
  // #2994: at large browser text the header is taller than the desktop chat's 4rem, so the open chat covered the ask and the
  // vote. The text size is the browser's own setting (as in seat-cards-island-prove), which moves media queries too. Its own
  // host with a long window: __shift puts a tab into the last 30 s, and no room waits out the checks above.
  await a.close();
  const chatDir = mkdtempSync(path.join(tmpdir(), "emberisle-vote-chat-"));
  let chatHost;
  try {
    const six = createExpandedGame({ humans: ["WWWWWWWWWWWWWWWW", "Tide", "Pine", "Dune", "Reed", "Moss"].map((name) => ({ name })), bots: 0, seed: 11 });
    let dealt = six;
    while (dealt.phase !== "roll") {
      const next = applyAction(dealt, dealt.current, chooseBotAction(dealt, dealt.current));
      assert.ifError(next.error);
      dealt = next.state;
    }
    const four = { ...game, players: game.players.map((p, i) => (i === 0 ? { ...p, name: "WWWWWWWWWWWWWWWW" } : p)).concat({ ...game.players[2], id: "p3", name: "Dune", color: dealt.players[3].color, resources: { timber: 0, grain: 0, ore: 0, clay: 0, wool: 0 } }) };
    const sixTurn = { ...dealt, current: "p0", primary: "p0", role: "primary", phase: "main", turn: 7 };
    const rooms = [["XVAI", sixTurn, { shape: 3, variant: "expanded" }], ["XVAE", four, { shape: 2 }], ["XVAG", four, { shape: 2 }], ["XVAH", four, { shape: 2 }], ["XVAF", sixTurn, { shape: 3, variant: "expanded" }], ["XVAJ", four, { shape: 2 }], ["XVAK", sixTurn, { shape: 3, variant: "expanded" }]];
    for (const [room, state, extra] of rooms) {
      const taken = state.players.map((p) => ({ id: `s${p.id.slice(1)}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `ui-${p.id}` })).sort((x, y) => x.id.localeCompare(y.id));
      writeFileSync(path.join(chatDir, `${room}.json`), JSON.stringify({ code: room, host: "s0", next: taken.length, chat: [], chatSeq: 0, game: state, seats: taken, savedAt: Date.now(), ...extra }));
    }
    chatHost = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], { cwd: new URL("../server/", import.meta.url), env: { ...process.env, PORT: "0", ROOMS_DIR: chatDir, RESULTS_DIR: `${chatDir}/results`, TURN_MS: "600000", TURN_VOTE_MS: "600000", GRACE_MS: "600000", HOLD_MS: "600000" } });
    chatHost.stderr.on("data", (d) => { hostErrors += d; });
    const chatPort = await new Promise((resolve, reject) => {
      chatHost.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
      chatHost.on("exit", (c) => reject(new Error(`chat host exited ${c}: ${hostErrors}`)));
    });
    const chatUrl = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${chatPort}`;
    const panel = 'section[aria-label="Table chat"]:not([data-testid])';
    const failures = [];
    const open = async (room) => {
      const pages = [];
      for (const seat of [0, 1]) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: "reduce" });
        const page = await context.newPage();
        page.on("pageerror", (e) => errors.push(String(e)));
        const cdp = await context.newCDPSession(page);
        await cdp.send("Page.enable");
        await page.addInitScript(({ code, secret }) => {
          localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
          localStorage.setItem("emberisle-seat-live", code);
          localStorage.setItem("emberisle-first-game-coach", '"done"');
          HTMLMediaElement.prototype.play = () => Promise.resolve();
          const now = Date.now.bind(Date);
          Date.now = () => now() + (window.__shift ?? 0);
        }, { code: room, secret: `ui-p${seat}` });
        await page.goto(chatUrl);
        await page.getByTestId("turn-extension-ask").waitFor({ timeout: 30000 });
        await page.getByRole("button", { name: /^Open chat/ }).click();
        await page.locator(panel).waitFor();
        pages.push({ page, cdp, who: seat ? "voter" : "seat on turn" });
      }
      return pages;
    };
    // The seats are the strip below 48rem wide, or under the 492 px the four-seat rail needs (rail-fits.ts).
    const size = async ({ page, cdp }, [width, height, px]) => {
      await page.setViewportSize({ width, height });
      await cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: Math.round((px * 13) / 16) } });
      await page.waitForFunction(([width, height, px]) => {
        const extension = document.querySelector('header [data-testid="turn-extension-ask"], header [data-testid="turn-extension-vote"], header [data-testid="turn-extension-result"]');
        return innerWidth === width && innerHeight === height && getComputedStyle(document.documentElement).fontSize === `${px}px` && extension?.hasAttribute(extension.dataset.testid === "turn-extension-result" ? "data-large" : "data-big") === px > 16 && !!document.querySelector('[data-testid="seat-strip"]') === (width < 48 * px || height < 492) && window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide;
      }, [width, height, px]);
    };
    // Sizes are of the window and the browser's text; 900x1100 is upright, where a computer has no Open chat button.
    for (const [room, cases] of [["XVAE", [[800, 600, 24], [800, 500, 32], [900, 1100, 32]]], ["XVAF", [[1024, 768, 16], [1024, 768, 24], [1024, 768, 32]]]]) {
      const pages = await open(room);
      // Every control: 44 px at least, in the window, and on top at its centre and near both ends. A chat control may first be
      // scrolled to inside the chat panel.
      const read = (page, selectors) => page.evaluate(({ selectors, panel }) => selectors.flatMap(([name, selector]) => {
        const found = [...document.querySelectorAll(selector)];
        if (!found.length) return [`${name} missing`];
        return found.flatMap((el) => {
          const chat = el.closest(panel);
          if (chat && getComputedStyle(chat).overflowY === "auto") chat.scrollTop += el.getBoundingClientRect().top - chat.getBoundingClientRect().top;
          const r = el.getBoundingClientRect();
          const on = [r.left + 8, r.x + r.width / 2, r.right - 8].every((x) => el.contains(document.elementFromPoint(x, r.y + r.height / 2)));
          if (chat) chat.scrollTop = 0;
          return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && on ? [] : [`${name} ${el.textContent.slice(0, 20)} ${[r.left, r.top, r.width, r.height].map(Math.round)}${on ? "" : " covered"}`];
        });
      }), { selectors, panel });
      const chatControls = [["menu", 'header [aria-label="Table menu"]'], ["Close chat", `${panel} [aria-label="Close chat"]`], ["Send", `${panel} input + button`], ["chat tab", `${panel} [role="tab"]`]];
      const check = async (state, selectors, ready) => {
        for (const sized of cases) {
          for (const tab of pages) {
            if (!ready(tab)) continue;
            await size(tab, sized);
            const label = `${room} ${sized[0]}x${sized[1]} text ${(sized[2] / 16) * 100}%, ${tab.who}, ${state}`;
            const desk = await tab.page.evaluate((panel) => !document.querySelector('.hud-col, [data-testid="chat-sheet"]') && !!document.querySelector(panel), panel);
            assert(desk, `${label}: the computer HUD with the chat open`);
            const bad = await read(tab.page, [...selectors, ...chatControls]);
            // At 800x500 and 200% there is no room for the whole panel; elsewhere the message box and Send need no scrolling.
            if (sized[1] >= 600) {
              const cut = await tab.page.evaluate((panel) => {
                const chat = document.querySelector(panel).getBoundingClientRect();
                return [...document.querySelectorAll(`${panel} input, ${panel} input + button`)].filter((el) => el.getBoundingClientRect().bottom > chat.bottom + 0.5).map((el) => `${el.tagName} below the panel's edge`);
              }, panel);
              bad.push(...cut);
            }
            if (sized[0] > sized[1]) {
              await tab.page.getByRole("button", { name: "Close chat" }).click();
              await tab.page.locator(panel).waitFor({ state: "hidden" });
              bad.push(...(await read(tab.page, [["Open chat", 'header [aria-label^="Open chat"]']])));
              await tab.page.getByRole("button", { name: /^Open chat/ }).click();
              await tab.page.locator(panel).waitFor();
            }
            console.log(`chat open ${label}: ${bad.length ? bad.join("; ") : "all pressable"}`);
            failures.push(...bad.map((b) => `${label}: ${b}`));
          }
        }
      };
      const ask = [["ask", 'header [data-testid="turn-extension-ask"]']];
      await check("ask link", ask, () => true);
      for (const { page } of pages) {
        await page.evaluate(() => { window.__shift = 575000; });
        await page.waitForFunction(() => document.querySelector('header [data-testid="turn-countdown"] + [data-testid="turn-extension-ask"]:not([data-quiet])'));
      }
      await check("last-30-s ask", ask, () => true);
      // Pressed from the DOM, so that on main's styles the vote checks still run after the ask checks have failed.
      await pages[0].page.getByTestId("turn-extension-ask").evaluate((el) => el.click());
      for (const { page } of pages) await page.getByTestId("turn-extension-vote").waitFor();
      await check("vote", [["No or Yes", 'header [data-testid="turn-extension-vote"] button']], (tab) => tab.who === "voter");
      // When the vote ends the chat's buttons keep their size: they do not jump under the pointer.
      const voter = pages[1];
      const closeSize = () => voter.page.getByRole("button", { name: "Close chat" }).evaluate((el) => [el.offsetWidth, el.offsetHeight]);
      const during = [];
      for (const sized of cases) { await size(voter, sized); during.push(await closeSize()); }
      await voter.page.getByRole("button", { name: "Yes, more time" }).click();
      await voter.page.getByTestId("turn-extension-vote").waitFor({ state: "detached" });
      for (const [i, [width, height, px]] of cases.entries()) {
        await voter.page.setViewportSize({ width, height });
        await voter.cdp.send("Page.setFontSizes", { fontSizes: { standard: px, fixed: Math.round((px * 13) / 16) } });
        await voter.page.waitForFunction(([width, height, px]) => innerWidth === width && innerHeight === height && getComputedStyle(document.documentElement).fontSize === `${px}px`, [width, height, px]);
        const after = await closeSize();
        const label = `${room} ${width}x${height} text ${(px / 16) * 100}%, vote ended: Close chat ${during[i].join("x")} then ${after.join("x")}`;
        console.log(label);
        if (`${after}` !== `${during[i]}`) failures.push(label);
      }
      for (const { page } of pages) await page.context().close();
    }
    assert.deepEqual(failures, [], "with the chat open the ask, the vote and the table's buttons can be pressed");
    console.log("chat open at large browser text: ask, No, Yes, Table menu, Open chat, Close chat, tabs and Send pressable at four and six seats");
    // #3026: after a No the open chat covered "did not pass." while the countdown still showed, and the line ended in "…". It
    // stays until the turn changes, so the 600-second turn leaves no race.
    const resulted = async (room, answer) => {
      const pages = await open(room);
      await pages[0].page.getByTestId("turn-extension-ask").click();
      await pages[1].page.getByRole("button", { name: answer, exact: true }).click();
      for (const { page } of pages) {
        await page.getByTestId("turn-extension-result").waitFor();
        // Into the last 30 s, from this turn's own deadline (60 s later after a pass): the rooms above have used some of it.
        await page.evaluate(() => { const t = window.__emberisle.getState().turnTimer; window.__shift = t.deadline - t.host - 25000; });
        await page.getByTestId("turn-countdown").waitFor();
      }
      return pages;
    };
    // At 16 px the chat starts at 64, as on main. At 768x440 main covers the line with this long name, so it need not be whole or clear.
    const resultLine = async (room, tab, sized, text, state, { whole = true, clear = true } = {}) => {
      await size(tab, sized);
      const got = await tab.page.getByTestId("turn-extension-result").evaluate((el, panel) => {
        const chat = document.querySelector(panel);
        const c = chat.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const inside = (q, box) => q.left >= box.left - 0.5 && q.top >= box.top - 0.5 && q.right <= box.right + 0.5 && q.bottom <= box.bottom + 0.5;
        const screen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        return {
          text: el.textContent,
          line: [r.left, r.top, r.right, r.bottom].map(Math.round),
          chat: [c.left, c.top, c.right, c.bottom].map(Math.round),
          whole: inside(r, screen) && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
          clear: [r.left + 8, r.x + r.width / 2, r.right - 8].every((x) => [r.top + 3, r.y + r.height / 2, r.bottom - 3].every((y) => el.contains(document.elementFromPoint(x, y)))),
          countdown: !!document.querySelector('header [data-testid="turn-countdown"]')?.checkVisibility(),
          typing: [...chat.querySelectorAll("input, input + button")].map((x) => inside(x.getBoundingClientRect(), c)),
        };
      }, panel);
      const label = `${room} ${sized[0]}x${sized[1]} text ${(sized[2] / 16) * 100}%, ${tab.who}, ${state}`;
      console.log(`chat open ${label}: ${JSON.stringify(got)}`);
      const ok = got.text === text && (!whole || got.whole) && (!clear || got.clear) && got.countdown && got.typing.length === 2 && got.typing.every(Boolean) && (sized[2] > 16 || got.chat[1] === 64);
      if (!ok) failures.push(`${label}: ${JSON.stringify(got)}`);
    };
    // The line makes the header row taller: on the seat on turn's tab, chat closed, the row's empty part takes no board corner.
    const corners = async (room, tab, sized) => {
      await size(tab, sized);
      await tab.page.getByRole("button", { name: "Close chat" }).click();
      await tab.page.locator(panel).waitFor({ state: "hidden" });
      await size(tab, sized);
      const got = await tab.page.evaluate(() => {
        const row = document.querySelector(".hud-header > div");
        const box = row.getBoundingClientRect();
        const under = window.__emberisle.getState().state.vertices.map((v) => ({ id: v.id, ...window.__isle.screenOf(v.id) })).filter((p) => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom);
        const blocked = under.filter((p) => {
          const el = document.elementFromPoint(p.x, p.y);
          return row.contains(el) && !el.closest('button, [data-testid="seat-strip"], [data-testid="turn-countdown"], [data-testid="turn-extension-result"]');
        }).map((p) => p.id);
        const pressed = ['[aria-label="Table menu"]', '[aria-label^="Open chat"]'].map((s) => {
          const button = row.querySelector(s);
          const r = button.getBoundingClientRect();
          return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        return { under: under.length, blocked, pressed, showing: ["turn-countdown", "turn-extension-result"].map((id) => !!row.querySelector(`[data-testid="${id}"]`)?.checkVisibility()) };
      });
      const label = `${room} ${sized[0]}x${sized[1]} text ${(sized[2] / 16) * 100}%, ${tab.who}, chat closed, board corners`;
      console.log(`${label}: ${JSON.stringify(got)}`);
      if (!got.under || got.blocked.length || !got.pressed.every(Boolean) || !got.showing.every(Boolean)) failures.push(`${label}: ${JSON.stringify(got)}`);
      await tab.page.getByRole("button", { name: /^Open chat/ }).click();
      await tab.page.locator(panel).waitFor();
    };
    let pages = await resulted("XVAG", "No");
    for (const sized of [[800, 600, 24], [800, 600, 32], [900, 1100, 32], [1024, 768, 16], [768, 440, 16]]) {
      const short = sized[1] === 440;
      for (const tab of pages) await resultLine("XVAG", tab, sized, "More time vote did not pass.", "vote failed", { whole: !short, clear: !short });
    }
    for (const { page } of pages) await page.context().close();
    // #3025: the passed vote's line, on the voter's tab. Not whole: the one-word name is wider than the line, on main too.
    pages = await resulted("XVAH", "Yes, more time");
    for (const sized of [[800, 600, 24], [800, 600, 32], [900, 1100, 24], [900, 1100, 32], [1024, 768, 32], [768, 440, 16]]) await resultLine("XVAH", pages[1], sized, "WWWWWWWWWWWWWWWW gets 60 seconds more.", "vote passed", { whole: false, clear: sized[2] > 16 });
    await corners("XVAH", pages[0], [800, 600, 32]);
    for (const { page } of pages) await page.context().close();
    // Six seats left the failed line one word wide beside the strip, and the chat without its message box.
    pages = await resulted("XVAI", "No");
    for (const sized of [[800, 600, 24], [800, 600, 32]]) {
      for (const tab of pages) await resultLine("XVAI", tab, sized, "More time vote did not pass.", "six seats, vote failed");
      await corners("XVAI", pages[0], sized);
    }
    for (const { page } of pages) await page.context().close();
    // One assert for all three rooms, so a failure in one still runs the rest.
    assert.deepEqual(failures, [], "the vote's result line is clear of the open chat, the failed one whole, and its header row takes no board corner");
    console.log("chat open after a vote: the failed line whole and uncovered, the passed line uncovered, beside the countdown; no board corner under the header row's empty part");
    // #3032: the ask and the vote make the header row taller too. Its empty part must take no board corner, on the seat on turn's
    // tab with the chat closed, and everything drawn in the row must still take its presses.
    // A resize reaches the island and the strip a few frames later, so the reading waits until both have held still for ten.
    const still = (page) => page.evaluate(() => new Promise((resolve) => {
      let last = "", same = 0;
      const frame = () => {
        const isle = window.__isle;
        const p = isle.screenOf(window.__emberisle.getState().state.vertices[0].id);
        const strip = document.querySelector('[data-testid="seat-strip"] [data-scroll]') ?? document.querySelector('[data-testid="seat-strip"]');
        const now = JSON.stringify([p.x, p.y, strip?.scrollLeft, strip?.offsetWidth, document.querySelector(".hud-header > div").offsetHeight]);
        same = now === last && !isle.refitDue && !isle.glide ? same + 1 : 0;
        last = now;
        if (same >= 10) resolve(); else requestAnimationFrame(frame);
      };
      frame();
    }));
    const rowClear = async (room, tab, sized, id) => {
      await size(tab, sized);
      await still(tab.page);
      const got = await tab.page.evaluate((id) => {
        const row = document.querySelector(".hud-header > div");
        const box = row.getBoundingClientRect();
        const controls = ['[data-testid="seat-strip"] .seat-card', '[data-testid="turn-countdown"]', `[data-testid="${id}"]`, '[aria-label="Table menu"]', '[aria-label^="Open chat"]'];
        const under = window.__emberisle.getState().state.vertices.map((v) => ({ id: v.id, ...window.__isle.screenOf(v.id) })).filter((p) => p.x >= box.left && p.x <= box.right && p.y >= box.top && p.y <= box.bottom);
        const blocked = under.filter((p) => {
          const el = document.elementFromPoint(p.x, p.y);
          return row.contains(el) && !el.closest(`${controls.join(", ")}, [data-testid="seat-strip"]`);
        }).map((p) => p.id);
        // The strip scrolls to the seat on turn, whose place is dealt at random, so the first card fully in view stands for the seats.
        // An upright window has no Open chat.
        const strip = row.querySelector('[data-testid="seat-strip"]').getBoundingClientRect();
        const inView = (el) => { const r = el.getBoundingClientRect(); return r.left >= strip.left - 1 && r.right <= strip.right + 1; };
        const pressed = Object.fromEntries(controls.map((s) => {
          const el = s.includes("seat-card") ? [...row.querySelectorAll(s)].find(inView) : row.querySelector(s);
          if (!el) return [s, s.includes("Open chat") && innerWidth < innerHeight ? true : "missing"];
          const r = el.getBoundingClientRect();
          return [s, el.contains(document.elementFromPoint(r.x + Math.min(r.width, innerWidth - r.x) / 2, r.y + r.height / 2))];
        }));
        return { under: under.length, blocked, notPressed: Object.keys(pressed).filter((s) => pressed[s] !== true) };
      }, id);
      const label = `${room} ${sized[0]}x${sized[1]} text ${(sized[2] / 16) * 100}%, ${tab.who}, ${id}, board corners`;
      console.log(`${label}: ${JSON.stringify(got)}`);
      if (!got.under || got.blocked.length || got.notPressed.length) failures.push(`${label}: ${JSON.stringify(got)}`);
    };
    // #3029: the countdown on a voter's tab: a wide name never pushes its seconds, or the menu, out of the window. A short name shows whole.
    const cut = [];
    const secondsIn = async (room, tab, sized, name, chat) => {
      await tab.page.evaluate((name) => {
        const st = structuredClone(window.__emberisle.getState().state);
        st.players.find((p) => p.id === st.current).name = name;
        window.__emberisle.setState({ state: st });
      }, name);
      await size(tab, sized);
      await still(tab.page);
      const got = await tab.page.evaluate(() => {
        const chip = document.querySelector('header [data-testid="turn-countdown"]');
        const text = chip.lastChild;
        const at = text.nodeValue.search(/\d+:\d\d$/);
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, text.nodeValue.length);
        const hit = (el, x, y) => el.contains(document.elementFromPoint(x, y));
        const c = chip.getBoundingClientRect(), s = range.getBoundingClientRect(), mid = s.top + s.height / 2;
        const label = chip.querySelector("[data-clock-name]") ?? chip;
        const bad = [];
        if (c.left < 0 || c.right > innerWidth) bad.push(`the chip runs from ${Math.round(c.left)} to ${Math.round(c.right)} px`);
        if (s.width < 10 || range.getClientRects().length !== 1 || s.left < c.left || s.right > c.right || !hit(chip, s.left + 1, mid) || !hit(chip, s.right - 1, mid)) bad.push("the seconds are cut");
        for (const q of ['[aria-label="Table menu"]', '[aria-label^="Open chat"]']) for (const el of document.querySelectorAll(`header ${q}`)) {
          const r = el.getBoundingClientRect();
          if (r.width && !hit(el, r.x + r.width / 2, r.y + r.height / 2)) bad.push(`${q} is covered`);
        }
        return { text: chip.textContent, chip: [Math.round(c.left), Math.round(c.right)], whole: label.scrollWidth <= label.clientWidth, bad };
      });
      if (name === "Jo" && !got.whole) got.bad.push("a short name is cut");
      if (!got.text.startsWith(`${name}: `)) got.bad.push("the chip names someone else");
      const label = `${room} ${sized[0]}x${sized[1]} text ${(sized[2] / 16) * 100}%, voter, chat ${chat}, countdown`;
      console.log(`${label}: ${JSON.stringify(got)}`);
      if (got.bad.length) cut.push(`${label}, "${name}": ${got.bad.join("; ")}`);
    };
    const tall = [[800, 600, 24], [800, 600, 32], [900, 1100, 32], [1024, 768, 32]];
    for (const room of ["XVAJ", "XVAK"]) {
      pages = await open(room);
      const [turn, voter] = pages;
      await voter.page.evaluate(() => { const t = window.__emberisle.getState().turnTimer; window.__shift = t.deadline - t.host - 25000; });
      await voter.page.locator('header [data-testid="turn-countdown"]').waitFor();
      for (const chat of ["open", "closed"]) {
        if (chat === "closed") { await voter.page.getByRole("button", { name: "Close chat" }).click(); await voter.page.locator(panel).waitFor({ state: "hidden" }); }
        for (const sized of tall) for (const name of ["WWWWWWWWWWWWWWWW", "Bartholomew Wax", "Jo"]) await secondsIn(room, voter, sized, name, chat);
      }
      await turn.page.getByRole("button", { name: "Close chat" }).click();
      await turn.page.locator(panel).waitFor({ state: "hidden" });
      await turn.page.evaluate(() => { const t = window.__emberisle.getState().turnTimer; window.__shift = t.deadline - t.host - 25000; });
      await turn.page.waitForFunction(() => document.querySelector('header [data-testid="turn-countdown"] + [data-testid="turn-extension-ask"]:not([data-quiet])'));
      for (const sized of tall) await rowClear(room, turn, sized, "turn-extension-ask");
      // Pressed from the DOM, so that on main's styles the vote is still read after the ask has failed.
      await turn.page.getByTestId("turn-extension-ask").evaluate((el) => el.click());
      await turn.page.getByTestId("turn-extension-vote").waitFor();
      for (const sized of tall) await rowClear(room, turn, sized, "turn-extension-vote");
      for (const { page } of pages) await page.context().close();
    }
    assert.deepEqual(failures, [], "while the ask or the vote shows, the header row's empty part takes no board corner and its controls take presses");
    console.log("ask and vote at large browser text: no board corner under the header row's empty part, at four and six seats");
    assert.deepEqual(cut, [], "at large text the countdown stays in the window with its seconds whole, and covers no button");
    console.log("countdown at large browser text: inside the window, the seconds whole, a short name whole, at four and six seats");
  } finally {
    chatHost?.kill("SIGKILL");
    rmSync(chatDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  assert.deepEqual(errors, []);
  console.log("PASS turn-extension-prove: two tabs, 1280x720 and 390x844; connected electorate, target excluded, 44px unobscured vote controls, phone safe area, 4px row gap and board fit with ballot hidden/shown, desktop voter fit; one countdown owner, full desktop instruction and unobscured header with chat open/closed, timed-player fit with vote shown/hidden; exact +60000ms, normal later action window/reload retention, once per turn, next-turn requester auto-yes, cancelled-vote recovery and No result; large-text ask button clear of Open chat beside the seat strip and the seat on turn kept in view as the vote opens; a long name whole inside the last-30-s button beside the seat rail at 200% text; on phones at large text the countdown chip and that button whole in the tray; the failed vote's line clear of the open chat at large browser text; zero page errors");
} finally {
  await browser?.close();
  await vite?.close();
  host?.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
