// #2255: the phone chat sheet at large text. At 320x568, 375x667, 568x320 and 667x375, at 100%, 150% and 200% root size
// (the lobby-text-prove rule), with six lines in the log: the log is at least two 22 px lines (44 px) tall and whole on
// screen once scrolled into view, and the input and Send are whole on screen, at once or after scrolling the sheet to its end.
// #2281: at 150% and 200% the Sounds & stickers tab shows a whole row of sound buttons, at once or after scrolling to it.
// At 100% the sheet does not scroll on either tab (it fits, as before), and the sheet, log and input rects print at 375x667,
// 390x844 and 667x375 so they can be compared with main.
// #2175: at 100% and 150% each tab is at least 44 px each way with its whole label showing, and at 100% no taller than 44 px.
// Online play is faked in the store (as hud-chat-guards-prove does), so no host runs. Run: npm run chat-sheet-text-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const VIEWS = [
  [320, 568],
  [375, 667],
  [568, 320],
  [667, 375],
  [390, 844],
];
const SCALES = [1, 1.5, 2];
const MIN_LOG = 44;

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];
const failures = [];
const check = (pass, msg) => {
  console.log(`${pass ? "ok  " : "FAIL"} ${msg}`);
  if (!pass) failures.push(msg);
};

async function loadOnlinePlay(page) {
  await page.evaluate(async () => {
    const { createGame } = await import("/src/lib/game/board.ts");
    const st = createGame({ seed: 20261213, humans: [{ name: "Ember" }, { name: "Tide" }, { name: "Pine" }], bots: 0 });
    st.phase = "main";
    st.rollOff = null;
    st.current = "p1";
    st.seq = 10;
    const seats = [
      { id: "s0", name: "Ember", color: "#d64933", ready: true, connected: true, bot: false },
      { id: "s1", name: "Tide", color: "#2b6cb0", ready: true, connected: true, bot: false },
      { id: "s2", name: "Pine", color: "#2f855a", ready: true, connected: true, bot: false },
    ];
    const chat = ["hi all", "good luck", "anyone have wood?", "I can trade ore", "nice roll", "gg so far"].map((text, i) => {
      const seat = seats[i % 3];
      return { id: i + 1, seat: seat.id, player: `p${i % 3}`, name: seat.name, color: seat.color, text, at: Date.now() - 6000 + i * 1000 };
    });
    window.__emberisle.setState({
      screen: "play",
      mode: "online",
      net: { say() {}, act() { return true; } },
      code: "TEXT",
      seatId: "s0",
      localId: "p0",
      spectator: false,
      legal: { outpost: [], path: [], stronghold: [], wayfarer: [] },
      seats,
      state: st,
      chat,
      unread: 0,
      chatOpen: false,
      chatDraft: "",
      pendingPlace: null,
      howTo: false,
      costs: false,
      tradeOpen: false,
      menuFor: null,
      banner: null,
      error: null,
    });
  });
  await page.getByRole("button", { name: /^Open chat/ }).waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => window.__isle?.lastSeq === 10 && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: 30_000 });
}

// Rects clipped by the viewport and by every ancestor whose overflow is not visible.
const measure = () => {
  const clip = (el) => {
    const r = el.getBoundingClientRect();
    let top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight), left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth);
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const q = p.getBoundingClientRect();
      top = Math.max(top, q.top); bottom = Math.min(bottom, q.bottom); left = Math.max(left, q.left); right = Math.min(right, q.right);
    }
    return { full: { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }, h: Math.max(0, bottom - top), w: Math.max(0, right - left) };
  };
  const whole = (el) => {
    if (!el) return false;
    const c = clip(el);
    return c.h >= c.full.height - 0.5 && c.w >= el.getBoundingClientRect().width - 0.5;
  };
  const sheet = document.querySelector('[data-testid="chat-sheet"]');
  const log = document.querySelector('[data-testid="chat-log"]');
  const input = document.getElementById("chat-input");
  const send = [...sheet.querySelectorAll("button")].find((b) => b.textContent.trim() === "Send");
  const round = (r) => [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n * 10) / 10).join(",");
  return {
    sheet: round(sheet.getBoundingClientRect()),
    log: log ? round(log.getBoundingClientRect()) : null,
    input: input ? round(input.getBoundingClientRect()) : null,
    logH: log ? Math.round(log.getBoundingClientRect().height) : 0,
    logWhole: whole(log),
    inputWhole: whole(input),
    sendWhole: whole(send),
    scrolls: sheet.scrollHeight > sheet.clientHeight + 0.5,
  };
};
// #2175: each tab is at least 44 px each way and its whole label shows; at 100% a long name wraps inside the 44 px tab.
const tabRects = () => [...document.querySelectorAll('[data-testid="chat-sheet"] [role="tab"]')].map((tab) => {
  const label = tab.querySelector("span");
  const r = tab.getBoundingClientRect();
  return { name: label.textContent, w: r.width, h: r.height, over: label.scrollWidth - label.clientWidth };
});
const toEnd = () => {
  const sheet = document.querySelector('[data-testid="chat-sheet"]');
  sheet.scrollTop = sheet.scrollHeight;
};
// The buttons of the soundboard's first row, and how many of them are whole on screen.
const firstRow = () => {
  const buttons = [...document.querySelectorAll('[data-testid="soundboard"] button')];
  const row = buttons.filter((b) => b.offsetTop === buttons[0].offsetTop);
  const whole = row.filter((b) => {
    const r = b.getBoundingClientRect();
    let top = 0, bottom = innerHeight, left = 0, right = innerWidth;
    for (let p = b.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const q = p.getBoundingClientRect();
      top = Math.max(top, q.top); bottom = Math.min(bottom, q.bottom); left = Math.max(left, q.left); right = Math.min(right, q.right);
    }
    return r.top >= top - 0.5 && r.bottom <= bottom + 0.5 && r.left >= left - 0.5 && r.right <= right + 0.5;
  });
  return { n: row.length, whole: whole.length };
};

try {
  for (const [width, height] of VIEWS) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await ctx.addInitScript(() => localStorage.setItem("emberisle-first-game-coach", '"done"'));
    const page = await ctx.newPage();
    const tag = `${width}x${height}`;
    page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
    page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle);
    await loadOnlinePlay(page);
    const scales = width === 390 ? [1] : SCALES;
    for (const scale of scales) {
      const at = `${tag} at ${scale * 100}%`;
      await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; window.dispatchEvent(new Event("resize")); }, 16 * scale);
      // The resize schedules its refit over the next frames (relayout), so the wait is for three quiet frames in a row.
      await page.evaluate(() => { window.__quiet = 0; });
      await page.waitForFunction(() => {
        const isle = window.__isle;
        window.__quiet = !isle.refitDue && !isle.glide && !isle.relayout ? window.__quiet + 1 : 0;
        return window.__quiet >= 3;
      }, null, { polling: "raf", timeout: 10_000 });
      if (!(await page.getByTestId("chat-sheet").count())) await page.getByRole("button", { name: /^Open chat/ }).click();
      await page.getByTestId("chat-sheet").waitFor({ timeout: 5000 });
      // The sheet is laid out when its box holds still for two frames.
      await page.evaluate(() => { window.__sheetKey = ""; window.__sheetSame = 0; });
      await page.waitForFunction(() => {
        const r = document.querySelector('[data-testid="chat-sheet"]').getBoundingClientRect();
        const key = [r.left, r.top, r.width, r.height].join();
        window.__sheetSame = key === window.__sheetKey ? window.__sheetSame + 1 : 0;
        window.__sheetKey = key;
        return window.__sheetSame >= 2;
      }, null, { polling: "raf", timeout: 10_000 });
      const top = await page.evaluate(measure);
      if (scale === 1 && [375, 390, 667].includes(width)) console.log(`     ${at} rects: sheet ${top.sheet} | log ${top.log} | input ${top.input}`);
      if (scale === 1) check(!top.scrolls, `${at}: the sheet fits without scrolling`);
      await page.evaluate(() => document.querySelector('[data-testid="chat-log"]').scrollIntoView({ block: "nearest" }));
      const seen = await page.evaluate(measure);
      check(seen.logH >= MIN_LOG && seen.logWhole, `${at}: the chat log is ${seen.logH} px tall (at least ${MIN_LOG}) and whole on screen${top.logWhole ? "" : " after scrolling the sheet"}`);
      await page.evaluate(toEnd);
      const end = await page.evaluate(measure);
      check(end.inputWhole && end.sendWhole, `${at}: the input and Send are whole on screen${top.inputWhole && top.sendWhole ? "" : " after scrolling the sheet"} (input ${end.inputWhole}, Send ${end.sendWhole})`);
      if (scale === 2) await page.screenshot({ path: `test-results/chat-sheet-text-${tag}-200.png` });
      const checkTabs = async (selected) => {
        if (scale > 1.5) return;
        const tabs = await page.evaluate(tabRects);
        const fits = tabs.length === 2 && tabs.every((t) => t.w >= 43.99 && t.h >= 43.99 && t.over <= 0 && (scale > 1 || t.h <= 44.5));
        check(fits, `${at}, ${selected} selected: the tab names are whole in 44 px tabs (${tabs.map((t) => `${t.name} ${t.w.toFixed(1)}x${t.h.toFixed(1)} over ${t.over}`).join("; ")})`);
      };
      await checkTabs("Chat");
      await page.getByRole("tab", { name: /Sounds/ }).click();
      await page.getByTestId("soundboard").waitFor({ timeout: 5000 });
      await checkTabs("Sounds");
      if (scale === 1) check(!(await page.evaluate(measure)).scrolls, `${at}: the sheet fits without scrolling on the Sounds & stickers tab`);
      if (scale > 1) {
        await page.evaluate(() => document.querySelector('[data-testid="soundboard"] button').scrollIntoView({ block: "nearest" }));
        const row = await page.evaluate(firstRow);
        check(row.n > 0 && row.whole === row.n, `${at}: a full row of sound buttons is on screen (${row.whole} of ${row.n} whole)`);
      }
      if (scale === 2) await page.screenshot({ path: `test-results/chat-sheet-text-${tag}-200-sounds.png` });
      await page.getByRole("tab", { name: /^Chat/ }).click();
      await page.evaluate(() => { document.querySelector('[data-testid="chat-sheet"]').scrollTop = 0; });
    }
    await ctx.close();
  }
  check(errors.length === 0, `no console or page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
} finally {
  await browser.close();
  await vite.close();
}
assert.equal(failures.length, 0, `${failures.length} chat sheet text-size failures:\n${failures.join("\n")}`);
console.log("chat-sheet-text-prove: all checks passed");
