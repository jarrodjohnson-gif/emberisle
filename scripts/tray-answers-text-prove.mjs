// #2257: at 150% and 200% text size the answer rows stay in the tray's visible box with no scrolling: a trade offer's No,
// Counter and Yes, the More time link, and the More time vote's No and Yes. A real three-seat table on server/host.mjs (the
// phone is Tide, p1; Ember, p0, plays; Pine, p2, is the third seat), the root size set as lobby-text-prove does (#2172 audit).
// Prints each button's rect and the share of its height inside the tray's visible box (clipped by every ancestor that clips) at 100%, 150%
// and 200%. Pass a folder to save screenshots: node --import ./server/register.mjs scripts/tray-answers-text-prove.mjs [dir]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "vite";
import { chromium } from "./proof-browser.mjs";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";

const SHOTS = process.argv[2] || null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const VIEWPORTS = [[375, 667], [320, 568], [667, 375], [568, 320], [440, 956], [956, 440]];
const SCALES = [1, 1.5, 2];
const STEP = 120_000;

const dir = mkdtempSync(path.join(tmpdir(), "emberisle-2257-"));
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
game.players[1].resources = { timber: 0, grain: 2, ore: 0, clay: 0, wool: 3 };
game.players[2].resources = { timber: 0, grain: 2, ore: 0, clay: 0, wool: 3 };
const seats = game.players.map((p, i) => ({ id: `s${i}`, name: p.name, color: p.color, ready: true, pid: p.id, secret: `ta-${p.id}` }));
const codes = VIEWPORTS.map((_, i) => `XTA${"BCDEFG"[i]}`);
// A second room per view, where the phone is Ember, p0, on its own turn (the last-30-s "Ask for more time" over End turn).
const ownCodes = VIEWPORTS.map((_, i) => `XTO${"BCDEFG"[i]}`);
for (const code of [...codes, ...ownCodes]) writeFileSync(path.join(dir, `${code}.json`), JSON.stringify({ code, host: "s0", next: 3, chat: [], chatSeq: 0, game, seats, shape: 2, savedAt: Date.now() }));

let host, vite, browser;
const errors = [];
const fails = [];
try {
  host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
    cwd: path.resolve("server"),
    env: { ...process.env, PORT: "0", ROOMS_DIR: dir, RESULTS_DIR: `${dir}/results`, TURN_MS: "900000", TURN_VOTE_MS: "900000", GRACE_MS: "900000", HOLD_MS: "900000", ACT_CAP: "1000", ACT_RATE: "1000" },
  });
  const hostPort = await new Promise((resolve, reject) => {
    host.stdout.on("data", (d) => { const m = String(d).match(/listening (\d+)/); if (m) resolve(Number(m[1])); });
    host.on("exit", (c) => reject(new Error(`host exited ${c}`)));
  });
  vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
  await vite.listen();
  const url = `http://127.0.0.1:${vite.httpServer.address().port}/?host=ws://127.0.0.1:${hostPort}`;
  browser = await chromium.launch({ paintBoard: !!SHOTS, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

  const tab = async (code, pid, viewport, phone) => {
    const ctx = await browser.newContext(phone
      ? { viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, reducedMotion: "reduce" }
      : { viewport, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    page.setDefaultTimeout(STEP);
    page.on("pageerror", (e) => errors.push(`${pid}: ${e}`));
    await page.addInitScript(({ code, secret }) => {
      if (!localStorage.getItem("emberisle-seat")) {
        localStorage.setItem("emberisle-seat", JSON.stringify({ code, secret }));
        localStorage.setItem("emberisle-seat-live", code);
      }
      HTMLMediaElement.prototype.play = () => Promise.resolve();
      // As turn-extension-prove (#2259): window.__shift (ms) moves this tab's clock, here forward into the turn's last 30 s.
      const now = Date.now.bind(Date);
      window.__real = now;
      Date.now = () => now() + (window.__shift ?? 0);
    }, { code, secret: `ta-${pid}` });
    await page.goto(url);
    await page.waitForFunction(() => window.__emberisle?.getState().state?.phase === "main", null, { timeout: STEP });
    return { ctx, page };
  };

  // Each button's share inside what shows of it: clipped by every ancestor whose overflow is not visible, and its centre not
  // under another element (a pinned row must not sit under the hand).
  const measure = (sel) => {
    const round = (n) => Math.round(n * 10) / 10;
    return [...document.querySelectorAll(sel)].map((el) => {
      const r = el.getBoundingClientRect();
      let l = r.left, t = r.top, rt = r.right, b = r.bottom;
      for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const ar = a.getBoundingClientRect();
        if (cs.overflowX !== "visible") { l = Math.max(l, ar.left); rt = Math.min(rt, ar.right); }
        if (cs.overflowY !== "visible") { t = Math.max(t, ar.top); b = Math.min(b, ar.bottom); }
        if (cs.position === "fixed") break;
      }
      l = Math.max(l, 0); t = Math.max(t, 0); rt = Math.min(rt, innerWidth); b = Math.min(b, innerHeight);
      // Up and down only: a vote button that runs past the column's side is #2258's (the vote's name row), not this proof's.
      const share = Math.max(0, b - t) / r.height;
      const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      const stack = document.querySelector("[data-hud-stack]");
      return {
        name: el.getAttribute("aria-label") || el.textContent.trim().slice(0, 24),
        rect: [round(r.left), round(r.top), round(r.width), round(r.height)],
        share: Math.round(share * 1000) / 10,
        top: !!hit && (el === hit || el.contains(hit)),
        hit: hit && !el.contains(hit) ? `${hit.tagName} ${hit.getAttribute("data-testid") || ""} ${String(hit.className).slice(0, 40)}` : undefined,
        scrollTop: stack ? Math.round(stack.scrollTop) : null,
        tray: stack ? [round(stack.getBoundingClientRect().top), round(stack.clientHeight), stack.scrollHeight] : null,
      };
    });
  };

  // The "more below" shade: while the pinned row is held at the tray's foot (its bottom on the foot and rows below it) the
  // stack's shade is hidden and the row's own ::before shade sits on its top edge; otherwise the stack's shade is at the foot,
  // as on main. Held is measured here, not read from the page's flag.
  const shade = () => {
    const round = (n) => Math.round(n * 10) / 10;
    const stack = document.querySelector("[data-hud-stack]");
    const cue = document.querySelector('[data-testid="hud-more-below"]');
    const row = stack.querySelector('.trade-answers, :scope > div:has(> button[data-testid^="turn-extension-"]:not([data-quiet]), > [data-testid="turn-extension-vote"] button)');
    const sr = stack.getBoundingClientRect();
    const more = stack.scrollHeight - stack.scrollTop - stack.clientHeight > 1;
    const rr = row?.getBoundingClientRect();
    // A row too tall to pin (data-pin-off, checked against pinRoom below) is in its own place, never held.
    const held = !!row && more && !stack.hasAttribute("data-pin-off") && rr.bottom + parseFloat(getComputedStyle(row).bottom) + parseFloat(getComputedStyle(stack).paddingBottom) > sr.bottom - 1;
    const cueShown = !!cue && getComputedStyle(cue).display !== "none";
    const cr = cueShown ? cue.getBoundingClientRect() : null;
    const before = row ? getComputedStyle(row, "::before") : null;
    const own = !!before && before.content !== "none" && before.position === "absolute" && parseFloat(before.height) > 0;
    // The row's shade ends on its top edge when its bottom offset is the row's own height.
    const onEdge = own && Math.abs(parseFloat(before.bottom) - rr.height) <= 1;
    // On your own turn in the column the shade sits over End turn, 58 px up (Hud.tsx), as on main.
    const lift = stack.querySelector(":scope > .end-footer") ? 58 : 0;
    const ok = held ? !cueShown && onEdge : !own && (!cueShown || Math.abs(cr.bottom + lift - cue.offsetParent.getBoundingClientRect().bottom) <= 1);
    return { cue: cr ? [round(cr.top), round(cr.bottom)] : null, row: rr ? [round(rr.top), round(rr.bottom)] : null, foot: round(sr.bottom), held, flag: stack.hasAttribute("data-pin-held"), own, onEdge, ok };
  };

  // The page's data-pin-off must match what is measured here: the row is taller than the room between the stack's top padding
  // and its sticky line (End turn's top less 8 px in the column, else the stack's bottom padding).
  const pinRoom = () => {
    const stack = document.querySelector("[data-hud-stack]");
    const row = stack.querySelector('.trade-answers, :scope > div:has(> button[data-testid^="turn-extension-"]:not([data-quiet]), > [data-testid="turn-extension-vote"] button)');
    if (!row) return { row: false, off: stack.hasAttribute("data-pin-off") };
    const cs = getComputedStyle(stack), sr = stack.getBoundingClientRect();
    const end = !row.matches(".trade-answers") && stack.querySelector(":scope > .end-footer");
    const room = (end ? end.getBoundingClientRect().top - 8 : sr.top + stack.clientHeight - parseFloat(cs.paddingBottom)) - sr.top - parseFloat(cs.paddingTop);
    return { row: true, height: row.offsetHeight, room: Math.round(room), off: stack.hasAttribute("data-pin-off"), position: getComputedStyle(row).position, z: getComputedStyle(row).zIndex };
  };

  // #2624: in place of fixed sleeps after a root size change, wait until the size has taken, the island's refit is settled
  // (as the wait below reads it) and the tray's layout (the stack and the buttons the sweep measures, or the turn line) is the
  // same on 3 frames in a row, within 10 s.
  const settled = async (page, px, sel) => {
    await page.evaluate(() => { window.__settle = { sig: "", n: 0 }; });
    await page.waitForFunction(({ px, sel }) => {
      const i = window.__isle;
      const st = window.__emberisle.getState().state;
      const root = getComputedStyle(document.documentElement).fontSize;
      const stack = document.querySelector("[data-hud-stack]");
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; };
      const sig = JSON.stringify([root, stack ? [...box(stack), stack.clientHeight, stack.scrollHeight, stack.scrollTop] : null, [...document.querySelectorAll(sel)].map(box)]);
      const ready = root === `${px}px` && i?.lastState && i.lastSeq === st.seq && !i.refitDue && !i.glide;
      const w = window.__settle;
      if (!ready || sig !== w.sig) { w.sig = sig; w.n = 0; return false; }
      return ++w.n >= 3;
    }, { px, sel }, { timeout: 10_000, polling: "raf" });
  };

  const sweep = async (page, screen, vp, sel, expect, quiet = [], prep = null) => {
    for (const s of SCALES) {
      if (prep) await prep(page);
      await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * s);
      await settled(page, 16 * s, `${sel}, [data-testid="turn-banner"]`);
      await page.waitForFunction(() => { const i = window.__isle; const st = window.__emberisle.getState().state; return i?.lastState && i.lastSeq === st.seq && !i.refitDue && !i.glide; }, null, { timeout: STEP });
      await settled(page, 16 * s, `${sel}, [data-testid="turn-banner"]`);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const tag = `${vp[0]}x${vp[1]}`;
      const rows = await page.evaluate(measure, quiet.includes(`${tag} ${s * 100}%`) ? '[data-testid="turn-banner"]' : sel);
      console.log(`${screen} ${tag} ${s * 100}%: ${JSON.stringify(rows)}`);
      assert.equal(rows.length, expect, `${screen} ${tag} ${s * 100}%: ${expect} buttons`);
      // The page's flag follows the row on its next scroll, resize or DOM change (the vote's seconds tick each second), so give
      // it up to 3 s to agree with the measured position; a flag that never agrees fails below.
      await page.waitForFunction(`(() => { const r = (${shade})(); return r.held === r.flag; })()`, null, { timeout: 3000 }).catch(() => {});
      const sh = await page.evaluate(shade);
      console.log(`${screen} ${tag} ${s * 100}% shade: ${JSON.stringify(sh)}`);
      if (!sh.ok) fails.push(`${screen} ${tag} ${s * 100}%: shade ${JSON.stringify(sh)}, wants ${sh.held ? "the row's own shade on its top edge and none at the foot" : "the shade at the tray's foot"}`);
      const pin = await page.evaluate(pinRoom);
      console.log(`${screen} ${tag} ${s * 100}% pin: ${JSON.stringify(pin)}`);
      const tooTall = pin.row && pin.height > pin.room + 1;
      // A row in its own place also paints as on main: under the "more below" shade (z-index auto).
      if (pin.off !== tooTall || (pin.off && (pin.position !== "static" || pin.z !== "auto"))) fails.push(`${screen} ${tag} ${s * 100}%: pin ${JSON.stringify(pin)}, wants data-pin-off only when the row is taller than its room, and then a row in its own place, under the shade`);
      // Only the wrapped last-30-s button may be too tall to pin; the offer and the vote must always pin whole.
      if (pin.off && !screen.startsWith("short-")) fails.push(`${screen} ${tag} ${s * 100}%: the row is too tall to pin (${JSON.stringify(pin)})`);
      // A row too tall to pin stays in its own place, as on main, and the shade at the foot (checked above) says there is more.
      if (!pin.off) for (const r of rows) if (r.share < 99.5 || !r.top || r.scrollTop) fails.push(`${screen} ${tag} ${s * 100}%: ${r.name} ${r.share}% of its height in view at scroll ${r.scrollTop}${r.top ? "" : `, covered by ${r.hit}`}`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${screen}-${tag}-${s * 100}.png`) });
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
  };

  // Moves the tab's clock to 28 s before the turn's end, so the ask is the last-30-s button; a state push can refresh the clock
  // skew, so this runs before each size, and a link that is still quiet fails.
  const lastThirty = async (page) => {
    await page.evaluate(() => { const s = window.__emberisle.getState(); window.__shift = s.turnTimer.deadline - s.clockSkew - window.__real() - 28000; });
    await page.waitForFunction(() => { const a = document.querySelector('[data-testid="turn-extension-ask"]'); return a && a.getAttribute("data-quiet") !== "true"; }, null, { timeout: 5000 });
  };

  for (const [i, vp] of VIEWPORTS.entries()) {
    const code = codes[i];
    const ember = await tab(code, "p0", { width: 360, height: 400 }, false);
    const pine = await tab(code, "p2", { width: 360, height: 400 }, false);
    const { ctx, page } = await tab(code, "p1", { width: vp[0], height: vp[1] }, true);
    await page.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: STEP });
    // The offer: Ember asks the table for 1 sheep for 1 wood. Tide can answer No, Counter or Yes.
    await ember.page.evaluate(() => window.__emberisle.getState().askTable({ timber: 1 }, { wool: 1 }));
    await page.getByTestId("trade-counter").waitFor();
    await sweep(page, "offer", vp, '[data-testid="trade-toast"] .trade-answers > button', 3);
    await ember.page.evaluate(() => window.__emberisle.getState().cancelTrade());
    await page.getByTestId("trade-toast").waitFor({ state: "detached" }).catch(() => {});
    // #2624: the cancel leaves "Nobody took it." in the tray for the store's 2.5 s outcome timer (BANNER_MS); wait for that line
    // and any banner to clear, and for the More time link the next sweep measures, within 10 s.
    await page.waitForFunction(() => {
      const s = window.__emberisle.getState();
      return !s.offer && !s.tradeOutcome && !s.banner && !document.querySelector('[data-testid="trade-outcome"], [data-testid="trade-toast"]') && !!document.querySelector('[data-testid="turn-extension-ask"]');
    }, null, { timeout: 10_000 });
    // The More time link, then the vote Ember asks for.
    await page.getByTestId("turn-extension-ask").waitFor();
    // The quiet link does not pin (look check on 0ea5409): at 200% on the two smallest views it stays in its own place under the
    // turn line, so there the turn line must be whole in view at scroll 0, with the shade at the tray's foot (checked above).
    await sweep(page, "ask", vp, '[data-testid="turn-extension-ask"]', 1, ["320x568 200%", "568x320 200%"]);
    // The link in the turn's last 30 s is a button (#2259) and pins; at 200% it wraps (Fable review on dd21cab).
    await sweep(page, "short-wait", vp, '[data-testid="turn-extension-ask"]', 1, [], lastThirty);
    await page.evaluate(() => { window.__shift = 0; });
    await page.waitForFunction(() => document.querySelector('[data-testid="turn-extension-ask"]')?.getAttribute("data-quiet") === "true");
    await ember.page.evaluate(() => { const s = window.__emberisle.getState(); const e = s.net.getTurnExtension(); s.net.requestTurnExtension(e.target, e.key); });
    await page.getByRole("button", { name: "Yes, more time" }).waitFor();
    await sweep(page, "vote", vp, '[data-testid="turn-extension-vote"] button', 2);
    // The vote wraps when data-big is set, which can come with no text change: the tray must make room for the taller row at once.
    // Read inside one task, so no tick of the vote's clock can run and hide a miss.
    if (vp[0] === 320) {
      await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
      await page.waitForFunction(() => document.querySelector('[data-testid="turn-extension-vote"]')?.hasAttribute("data-big"), null, { timeout: STEP });
      const floor = await page.evaluate(async () => {
        const stack = document.querySelector("[data-hud-stack]"), vote = document.querySelector('[data-testid="turn-extension-vote"]');
        vote.removeAttribute("data-big");
        stack.dispatchEvent(new Event("scroll"));
        await null;
        const oneLine = [vote.parentElement.offsetHeight, parseFloat(stack.style.minHeight)];
        vote.setAttribute("data-big", "true");
        await null;
        return { oneLine, twoLines: [vote.parentElement.offsetHeight, parseFloat(stack.style.minHeight)] };
      });
      console.log(`vote 320x568 200% wrap: ${JSON.stringify(floor)}`);
      if (floor.twoLines[0] <= floor.oneLine[0] || floor.oneLine[1] !== floor.oneLine[0] + 26 || floor.twoLines[1] !== floor.twoLines[0] + 26) fails.push(`vote 320x568 200%: the tray's floor follows the row when it wraps ${JSON.stringify(floor)}`);
      await page.evaluate(() => { document.documentElement.style.fontSize = ""; });
    }
    await ctx.close();
    await ember.ctx.close();
    await pine.ctx.close();
    // Ember's own turn on the phone: "Ask for more time" in its last 30 s, over End turn in the column.
    const tide = await tab(ownCodes[i], "p1", { width: 360, height: 400 }, false);
    const pine2 = await tab(ownCodes[i], "p2", { width: 360, height: 400 }, false);
    const own = await tab(ownCodes[i], "p0", { width: vp[0], height: vp[1] }, true);
    await own.page.waitForFunction(() => window.__isle?.lastState && !window.__isle.refitDue && !window.__isle.glide, null, { timeout: STEP });
    await own.page.getByTestId("turn-extension-ask").waitFor();
    await sweep(own.page, "short-own", vp, '[data-testid="turn-extension-ask"]', 1, [], lastThirty);
    await own.ctx.close();
    await tide.ctx.close();
    await pine2.ctx.close();
  }
  assert.deepEqual(errors, [], "no page errors");
  assert.deepEqual(fails, [], "every answer button is whole in the tray's visible box, on top, with no scrolling");
  console.log("ok   tray-answers-text-prove: offer, More time (quiet and last 30 s, waiting and own turn) and vote buttons stay in the tray at 100%, 150% and 200%, or a row too tall to pin stays in its place, and the shade below them, on 6 phone views");
} finally {
  await browser?.close();
  await vite?.close();
  // The host saves into dir as it shuts down, so wait for it to exit before removing dir.
  if (host && host.exitCode === null && host.signalCode === null) await new Promise((r) => { host.once("exit", r); host.kill("SIGKILL"); });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
process.exit(0);
