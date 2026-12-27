// #2867: at large text on an upright phone a chat bubble stays on screen, whole, and clear of Open chat and the turn tray.
// A real online table (host, one guest, one bot): the guest sends a line and the host's bubble is measured.
// Run: npm run chat-bubble-large-text-prove
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const TEMP = mkdtempSync(path.join(tmpdir(), "emberisle-chat-bubble-"));
for (const dir of ["rooms", "profiles"]) mkdirSync(path.join(TEMP, dir));
const SHOTS = process.env.SHOTS;

const SIZES = [
  { width: 320, height: 568, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { width: 440, height: 956, insets: { top: 62, right: 0, bottom: 34, left: 0 } },
];
const SCALES = [1, 1.5, 2];
// A sentence a player typed (#2867) and the shortest kind of quick line.
const LINES = ["Anyone have some brick to spare for me?", "nice roll"];

let host, vite, browser;
let hostLog = "";
const failures = [];
const errors = [];

function listeningPort(child) {
  return new Promise((resolve, reject) => {
    let stdout = "";
    const timer = setTimeout(() => reject(new Error(`host startup timed out: ${hostLog}`)), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      hostLog = `${hostLog}${chunk}`.slice(-4000);
      const match = stdout.match(/listening (\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.stderr.on("data", (chunk) => { hostLog = `${hostLog}${chunk}`.slice(-4000); });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`host exited ${code}: ${hostLog}`)); });
  });
}

// The bubble's box, and everything that may not cover it or push it off the screen.
function measure(insets) {
  const box = (el) => el.getBoundingClientRect();
  const bubble = document.querySelector('[data-testid="chat-bubble"] > div');
  const b = box(bubble);
  const hit = (el) => {
    if (!el) return null;
    const r = box(el);
    const w = Math.min(b.right, r.right) - Math.max(b.left, r.left);
    const h = Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top);
    return w > 0.5 && h > 0.5 ? `${Math.round(w)}x${Math.round(h)}` : null;
  };
  const text = bubble.querySelector("span.break-words");
  return {
    box: [b.left, b.top, b.right, b.bottom].map(Math.round),
    safe: [insets.left, insets.top, innerWidth - insets.right, innerHeight - insets.bottom],
    clipped: text.scrollHeight > text.clientHeight + 1 || text.scrollWidth > text.clientWidth + 1,
    openChat: hit(document.querySelector('button[aria-label^="Open chat"]')),
    badge: hit(document.querySelector('[data-testid="chat-unread"]')),
    tray: hit(document.querySelector(".hud-tray")),
    size: parseFloat(getComputedStyle(text).fontSize),
    // What a 100% screen must keep: the bubble's widest and its type.
    maxWidth: getComputedStyle(bubble).maxWidth,
  };
}

// A sound or sticker bubble: its tail points at the speaker, and nothing covers it.
function measureOther({ testid, speaker }) {
  const bubble = document.querySelector(`[data-testid="${testid}"] > div`);
  const box = (el) => el.getBoundingClientRect();
  const b = box(bubble), tail = box(bubble.querySelector(":scope > [aria-hidden]")), cell = box(document.querySelector(`.seat-card[data-testid="seat-${speaker}"]`));
  const chat = box(document.querySelector('button[aria-label^="Open chat"]'));
  return {
    tailOff: Math.round(tail.left + tail.width / 2 - (cell.left + cell.width / 2)),
    underChat: b.right > chat.left + 0.5 && b.bottom > chat.top + 0.5 && b.top < chat.bottom - 0.5,
    rule: testid === "sound-bubble" ? box(bubble.querySelector(".h-0\\.5")).height : null,
  };
}

try {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: path.join(ROOT, "server"),
    env: { ...process.env, PORT: "0", ROOMS_DIR: `${TEMP}/rooms`, RESULTS_DIR: `${TEMP}/rooms/results`, PROFILES_DIR: `${TEMP}/profiles` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const hostPort = await listeningPort(host);
  vite = await createServer({ root: ROOT, server: { host: "127.0.0.1", port: 0, strictPort: true }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${hostPort}`;
  browser = await chromium.launch({ paintBoard: !!process.env.SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  for (const { width, height, insets } of SIZES) {
    const contexts = [];
    const tabs = [];
    for (const name of ["Ember", "Tide"]) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
      contexts.push(context);
      const page = await context.newPage();
      await (await context.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
      page.on("pageerror", (error) => errors.push(`${width}x${height} ${name}: ${error}`));
      page.on("console", (message) => message.type() === "error" && errors.push(`${width}x${height} ${name}: ${message.text()}`));
      await page.addInitScript((seatName) => {
        localStorage.setItem("emberisle-name", seatName);
        localStorage.setItem("emberisle-chat-open", "0");
        localStorage.setItem("emberisle-first-game-coach", '"done"');
      }, name);
      await page.goto(url);
      await page.waitForFunction(() => window.__emberisle?.getState().screen === "title", null, { timeout: 30000 });
      tabs.push(page);
    }
    const [mine, guest] = tabs;
    await mine.getByRole("button", { name: "Host a table" }).click();
    const code = (await mine.getByTestId("table-code").textContent()).trim();
    await guest.getByPlaceholder(/code/i).fill(code);
    await guest.getByRole("button", { name: "Join" }).click();
    await guest.getByTestId("table-code").waitFor();
    await mine.getByTestId("add-bot").first().click();
    for (const page of tabs) await page.evaluate(() => window.__emberisle.getState().setReady(true));
    await mine.waitForFunction(() => window.__emberisle.getState().seats.length === 3 && window.__emberisle.getState().seats.every((s) => s.ready), null, { timeout: 15000 });
    await mine.evaluate(() => window.__emberisle.getState().startTable());
    for (const page of tabs) await page.waitForFunction(() => window.__emberisle.getState().state?.phase === "rollOff", null, { timeout: 15000 });
    await mine.waitForSelector(".hud-tray");

    for (const turn of ["waiting", "yours"]) {
      // Your own turn, after the roll, with a full hand: the tray at its tallest. Set on this page only.
      if (turn === "yours") await mine.evaluate(() => {
        const { state, localId } = window.__emberisle.getState();
        const players = state.players.map((p) => (p.id === localId ? { ...p, resources: { timber: 2, clay: 2, wool: 2, grain: 2, ore: 2 } } : p));
        window.__emberisle.setState({ state: { ...state, players, phase: "main", rollOff: null, current: localId, dice: [3, 4] } });
      });
      for (const scale of SCALES) {
        await mine.evaluate((scale) => { document.documentElement.style.fontSize = scale === 1 ? "" : `${16 * scale}px`; }, scale);
        for (const [i, line] of LINES.entries()) {
          const tag = `${width}x${height} ${scale * 100}% ${turn} "${line}"`;
          await guest.evaluate((line) => window.__emberisle.getState().sendChat(line), line);
          const bubble = mine.getByTestId("chat-bubble").filter({ hasText: line });
          await bubble.waitFor({ timeout: 10000 });
          // Hold it still (and past its fade) while it is measured and pictured.
          await bubble.evaluate((el) => el.firstElementChild.getAnimations().forEach((a) => { a.pause(); a.currentTime = 1000; }));
          await mine.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
          const m = await mine.evaluate(measure, insets);
          if (SHOTS) await mine.screenshot({ path: `${SHOTS}/${width}x${height}-${scale * 100}-${turn}-${i}.png` });
          console.log(tag, JSON.stringify(m));
          if (scale === 1) {
            // Nothing changes at 100%.
            if (m.maxWidth !== "192px" || m.size !== 14) failures.push(`${tag}: 100% bubble is ${m.size}px in ${m.maxWidth}, not 14px in 192px`);
          } else {
            const [l, t, r, btm] = m.box, [sl, st, sr, sb] = m.safe;
            if (l < sl + 8 || r > sr - 8 || t < st || btm > sb) failures.push(`${tag}: bubble ${m.box} leaves the safe area ${m.safe} or its 8 px margin`);
            if (m.clipped) failures.push(`${tag}: words are cut off`);
            if (m.openChat) failures.push(`${tag}: under Open chat by ${m.openChat}`);
            if (m.badge) failures.push(`${tag}: under the unread badge by ${m.badge}`);
            if (turn === "yours" && m.tray) failures.push(`${tag}: under the turn tray by ${m.tray}`);
          }
          await bubble.waitFor({ state: "detached", timeout: 10000 });
        }
      }
    }
    // Sounds and stickers share the placing code. One size at 200% is enough for them.
    if (width === 320) {
      await mine.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
      for (const testid of ["sound-bubble", "reaction"]) {
        await guest.evaluate(async (testid) => {
          const talk = await import("/src/components/game/talk.tsx");
          if (testid === "sound-bubble") talk.sendBoard("sb_perfect");
          else talk.sendReaction(Object.keys(await talk.loadEmotes())[0]);
        }, testid);
        const bubble = mine.getByTestId(testid);
        await bubble.waitFor({ timeout: 10000 });
        if (testid === "reaction") await bubble.locator("img, svg, canvas").first().waitFor({ state: "attached", timeout: 10000 });
        await bubble.evaluate((el) => el.firstElementChild.getAnimations().forEach((a) => { a.pause(); a.currentTime = 500; }));
        await mine.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        const speaker = await guest.evaluate(() => window.__emberisle.getState().localId);
        const m = await mine.evaluate(measureOther, { testid, speaker });
        if (SHOTS) await mine.screenshot({ path: `${SHOTS}/${width}x${height}-200-${testid}.png` });
        const tag = `${width}x${height} 200% ${testid}`;
        console.log(tag, JSON.stringify(m));
        if (Math.abs(m.tailOff) > 4) failures.push(`${tag}: the tail is ${m.tailOff} px off the speaker`);
        if (m.underChat) failures.push(`${tag}: under Open chat`);
        if (m.rule === 0) failures.push(`${tag}: the line under the label is gone`);
      }
    }
    for (const context of contexts) await context.close();
  }
  if (errors.length) failures.push(...errors);
  if (failures.length) throw new Error(`\n${failures.join("\n")}`);
  console.log("PASS chat-bubble-large-text-prove");
} finally {
  await browser?.close();
  await vite?.close();
  host?.kill("SIGKILL");
  rmSync(TEMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
