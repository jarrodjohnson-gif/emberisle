// #557: simultaneous phone overlays through rotation. A real online table (the phone hosts, small tabs join as the other seats)
// with the chat sheet open together with (a) another seat's trade toast and (b) the wayfarer's "Take from whom?" prompt, at
// three and four seats, on 390x844 and 360x640 held both ways with notch insets (CDP, as hud-safe-area-prove). Each table is one
// page that rotates away and back (portrait -> landscape -> portrait, and landscape -> portrait -> landscape), and after the
// open and after every rotation:
// - every overlay (chat sheet, toast, prompt) lies inside the viewport and the safe area, and no two overlap;
// - the actions (Yes, No, the seat buttons) and the close control have in-viewport, non-zero boxes at least 44 px tall and
//   wide (the chat's Minimize keeps its 24 px header size), and are the topmost element at their centre (tappable);
// - every seat's points show, inside the viewport and uncovered;
// - Escape from the chat box closes the chat (the top overlay) and leaves the toast or prompt.
// Board targets are not checked here: while the sheet is open its backdrop covers the whole board by design, and a tap on
// the board only closes the sheet (chat-prove); once it is closed nothing but the prompt or toast is on screen. End turn is
// not checked either: an offer only exists on the asker's turn, so it and the phone's End turn are never on screen together.
// #2705: `--sizes=extra` (npm run rotate-overlays-sizes-prove, its own CI step) runs the same checks at the iPhone Duo's inner
// screen (626x890) and outer screen (466x678) and the first iPhone SE (320x568), each held both ways with its own insets.
// #2972: at 320x568 with four seats, the chat also stays open when its one-second "is the sheet too short?" timer ends just as the
// phone turns, before the page hears of the turn (turnAsTimerEnds).
// Zero console errors. Run: npm run rotate-overlays-prove. Port from VITE_PORT, default 8557.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const STEP_MS = 120_000;
const PORT = Number(process.env.VITE_PORT) || 8557;
const NOTCH = {
  portrait: { top: 47, right: 0, bottom: 34, left: 0 },
  landscape: { top: 0, right: 47, bottom: 21, left: 47 },
};
const FLAT = { top: 0, right: 0, bottom: 0, left: 0 };
const EXTRA_ONLY = process.argv.includes("--sizes=extra");
// A size without its own `insets` is a notched phone (NOTCH).
const SIZES = EXTRA_ONLY
  ? [
      { width: 626, height: 890, insets: { portrait: { ...FLAT, bottom: 20 }, landscape: { ...FLAT, bottom: 20 } } },
      { width: 466, height: 678, insets: { portrait: { ...FLAT, right: 44, bottom: 20 }, landscape: { ...FLAT, top: 44, bottom: 20 } } },
      { width: 320, height: 568, insets: { portrait: FLAT, landscape: FLAT } },
    ]
  : [
      { width: 390, height: 844 },
      { width: 360, height: 640 },
    ];
const SEATS = [3, 4];
mkdirSync("test-results", { recursive: true });

const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  // The host allows 8 new tables, then one per 30 s (OPEN_CAP). The extra sizes open 12, so a fast machine could be refused.
  env: { ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results`, OPEN_CAP: "100" },
});
// G5: stop the host before its rooms dir goes, or a SIGTERM flush recreates the dir.
process.on("exit", () => {
  host.kill("SIGKILL");
  rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5 });
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
const hostPort = await new Promise((resolve) =>
  host.stdout.on("data", (d) => {
    const m = String(d).match(/listening (\d+)/);
    if (m) resolve(Number(m[1]));
  }),
);
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const URL_ = `http://127.0.0.1:${PORT}/?host=ws://127.0.0.1:${hostPort}`;
const browser = await chromium.launch({
  paintBoard: false, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

const errors = [];
const fails = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: STEP_MS });

// A phone with notch insets for its current orientation; `turn` rotates it and swaps the insets with it.
async function phone(width, height, held) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(STEP_MS);
  const p = { ctx, page, cdp: await ctx.newCDPSession(page), tag: "" };
  page.on("console", (m) => m.type() === "error" && errors.push(`${p.tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${p.tag}: ${e}`));
  p.tag = `@${width}x${height}`;
  p.held = held;
  p.insets = held[width > height ? "landscape" : "portrait"];
  await p.cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: p.insets });
  await page.goto(URL_);
  await page.waitForFunction(() => window.__emberisle);
  return p;
}

async function turn(p, width, height) {
  const insets = p.held[width > height ? "landscape" : "portrait"];
  p.insets = insets;
  p.tag = p.tag.replace(/@.*/, "") + `@${width}x${height}`;
  // Set insets before viewport resize so target orientation insets apply immediately, avoiding intermediate notch crush
  await p.cdp.send("Emulation.setSafeAreaInsetsOverride", { insets });
  await p.page.setViewportSize({ width, height });
  const want = [insets.top, insets.right, insets.bottom, insets.left];
  await until(
    p.page,
    ([w, h, want]) => {
      const probe = document.body.appendChild(Object.assign(document.createElement("div"), {
        style: "position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)",
      }));
      const cs = getComputedStyle(probe);
      const got = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat);
      probe.remove();
      return innerWidth === w && innerHeight === h && got.every((v, i) => v === want[i]);
    },
    [width, height, want],
  );
  // Layout follows the resize event on the next frame; two frames let React commit the portrait/landscape swap.
  await p.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  // Ensure post-rotation chrome and offer measurements have settled so transient intermediate heights do not linger.
  await p.page.waitForFunction(() => {
    const toast = document.querySelector('[data-testid="trade-toast"]');
    if (toast) {
      const h = toast.getBoundingClientRect().height;
      const rootH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--active-offer-height") || "0");
      if (rootH > 0 && Math.abs(rootH - (h + 8)) > 1) return false;
    }
    return true;
  }, null, { timeout: STEP_MS });
}

async function table(seats, width, height, held) {
  const p = await phone(width, height, held);
  const { page } = p;
  p.guests = [];
  await page.getByRole("button", { name: "Host a table" }).click();
  const code = (await page.getByTestId("table-code").textContent()).trim();
  for (let i = 1; i < seats; i++) {
    const g = await browser.newPage({ viewport: { width: 360, height: 400 } });
    g.setDefaultTimeout(STEP_MS);
    g.on("pageerror", (e) => errors.push(`guest: ${e}`));
    await g.goto(`${URL_}&code=${code}`);
    await g.getByRole("button", { name: `Join table ${code}`, exact: true }).click({ timeout: STEP_MS });
    await g.getByTestId("table-code").waitFor({ timeout: STEP_MS });
    await g.getByRole("button", { name: "Ready", exact: true }).press("Enter");
    p.guests.push(g);
  }
  await page.getByRole("button", { name: "Ready", exact: true }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await until(page, () => window.__emberisle.getState().state?.phase === "rollOff");
  await page.getByRole("button", { name: /^Open chat/ }).waitFor();
  return p;
}

// Fixtures, not product changes: the other seats are idle tabs, so the client is put in the state a live table reaches.
// "trade": it is the phone's main phase and another seat has an offer open. "steal": the wayfarer is placed on a hex with
// several seats to rob, so the phone is asked "Take from whom?".
async function fixture(p, kind) {
  await p.page.evaluate((kind) => {
    const g = window.__emberisle;
    const s = g.getState();
    const st = structuredClone(s.state);
    const others = st.players.filter((x) => x.id !== s.localId);
    // An offer only exists on the asker's turn, so the trade fixture is the other seat's turn; the steal is the phone's own.
    st.current = kind === "trade" ? others[0].id : s.localId;
    st.phase = kind === "trade" ? "main" : "robber";
    st.seq += 1;
    // #537: unpaid asks use a compact demand (Dismiss only). This proof measures Yes/No hit targets, so the phone must cover the ask.
    if (kind === "trade") {
      const me = st.players.find((x) => x.id === s.localId);
      me.resources = { ...me.resources, ore: Math.max(me.resources.ore ?? 0, 1) };
      me.goods = Object.values(me.resources).reduce((n, x) => n + x, 0);
    }
    const hexes = st.hexes.filter((h) => h.id !== st.robberHex).map((h) => h.id);
    g.setState(
      kind === "trade"
        ? {
            state: st,
            pendingSteal: null,
            offer: { tradeId: "t557", from: others[0].id, fromName: others[0].name, give: { wool: 2 }, want: { ore: 1 }, until: Date.now() + 3_600_000 },
            declined: [],
          }
        : {
            state: st,
            offer: null,
            legal: { ...(s.legal ?? {}), wayfarer: hexes, steal: {} },
            pendingSteal: { hexId: hexes[0], kind: "moveRobber", targets: others.map((x) => x.id) },
          },
    );
  }, kind);
  await (kind === "trade" ? p.page.getByTestId("trade-toast") : p.page.getByText("Take from whom?")).waitFor();
}

// Everything on screen the overlays and the HUD put in the player's way, measured in one pass.
function measure({ insets, kind }) {
  const rect = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height };
  };
  // The chat sheet's backdrop is transparent and only there to catch the tap that closes it; it hides nothing.
  const seen = (b) => document.elementsFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2).find((e) => e.getAttribute("data-testid") !== "chat-backdrop");
  const top = (el) => {
    const hit = seen(el.getBoundingClientRect());
    return !!hit && el.contains(hit);
  };
  const named = (el) => (el.getAttribute("aria-label") || el.textContent.trim() || el.tagName).slice(0, 24);
  const box = (el) => ({ name: named(el), ...rect(el), tappable: top(el) });
  const find = (re, within) => [...(within ?? document).querySelectorAll("button")].find((b) => re.test(b.textContent.trim() || b.getAttribute("aria-label") || ""));
  const chat = document.querySelector('[data-testid="chat-sheet"]');
  const toast = document.querySelector('[data-testid="trade-toast"]');
  const prompt = [...document.querySelectorAll("span")].find((s) => s.textContent === "Take from whom?")?.parentElement ?? null;
  const overlays = { chat, [kind === "trade" ? "toast" : "prompt"]: kind === "trade" ? toast : prompt };
  const controls = [];
  // The chat sheet's Minimize is a 24 px header control by design (chat-prove and hud-safe-area-prove pin the header's row and its
  // fit in the landscape safe area), so it is held to its own size plus the safe-area and tappable checks; the sheet's
  // tabs, emoji and sound chips are #460's glass controls and are not checked here (#899 removed the filter chips and presets).
  if (chat) controls.push({ ...box(chat.querySelector('button[aria-label="Close chat"]')), min: 44 });
  if (kind === "trade") for (const n of [/^Yes$/, /^No$/]) controls.push(box(find(n, toast)));
  else for (const b of prompt.querySelectorAll("button")) controls.push(box(b));
  const seats = [...document.querySelectorAll('[data-testid="seat-vp"]')].map((el) => {
    const b = el.getBoundingClientRect();
    const hit = seen(b);
    return { text: el.textContent.trim().slice(0, 6), ...rect(el), shown: el.checkVisibility(), uncovered: !!hit && !!hit.closest('[data-testid^="seat-"]') };
  });
  return {
    safe: { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom },
    vw: innerWidth,
    vh: innerHeight,
    overlays: Object.fromEntries(Object.entries(overlays).map(([k, el]) => [k, rect(el)])),
    controls,
    seats,
    strip: rect(document.querySelector('[data-testid="seat-strip"]')),
    focus: document.activeElement?.id ?? document.activeElement?.tagName,
  };
}

const inside = (b, s) => b.l >= s.l - 0.5 && b.t >= s.t - 0.5 && b.r <= s.r + 0.5 && b.b <= s.b + 0.5;
const hit = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;

async function prove(p, label, kind) {
  const { page } = p;
  const tag = `${p.tag} ${label}`;
  const chat = page.getByTestId("chat-sheet");
  await chat.waitFor();
  await page.waitForFunction(() => document.querySelector('[data-testid="chat-sheet"]')?.getAnimations().every((a) => a.playState === "finished"), null, { timeout: STEP_MS });
  const m = await page.evaluate(measure, { insets: p.insets, kind });
  const names = Object.keys(m.overlays);
  check(`${tag}: ${names.join(" + ")} overlays are present`, names.every((k) => m.overlays[k]));
  for (const [k, b] of Object.entries(m.overlays)) {
    if (!b) continue;
    // The chat sheet is a bottom sheet that bleeds to the screen edges; what must stay clear of the insets is its controls (below).
    check(`${tag}: ${k} is non-zero and inside ${k === "chat" ? "the viewport" : "the safe area"}`, b.w > 0 && b.h > 0 && inside(b, k === "chat" ? { l: 0, t: 0, r: m.vw, b: m.vh } : m.safe), b);
  }
  const o = Object.entries(m.overlays);
  for (let i = 0; i < o.length; i++) {
    for (let j = i + 1; j < o.length; j++) {
      if (o[i][1] && o[j][1]) check(`${tag}: ${o[i][0]} and ${o[j][0]} do not overlap`, !hit(o[i][1], o[j][1]), [o[i][1], o[j][1]].map((b) => [b.l, b.t, b.r, b.b].map(Math.round)));
    }
  }
  const small = m.controls.filter((c) => !(c.w >= (c.min ?? 44) && c.h >= (c.min ?? 44) && inside(c, m.safe) && c.tappable));
  check(`${tag}: ${m.controls.length} actions are 44 px (Minimize 44 px), inside the safe area and tappable`, m.controls.length > 0 && small.length === 0, small.map((c) => [c.name, Math.round(c.w), Math.round(c.h), c.tappable]));
  const seats = m.seats.filter((s) => s.shown);
  const lost = seats.filter((s) => !(s.w > 0 && s.h > 0 && inside(s, { l: 0, t: 0, r: m.vw, b: m.vh }) && s.uncovered));
  check(`${tag}: ${seats.length} seat point totals are visible and uncovered`, seats.length === p.seats && lost.length === 0, lost.length ? lost : undefined);
  await page.screenshot({ path: `test-results/rotate-overlays-${p.tag.replace(/[^a-z0-9]+/gi, "-")}-${kind}-${label.replace(/[^a-z0-9]+/gi, "-")}.png` });
}

// Robust opener wait: ensures opener is attached, visible, enabled, stable, and retries once if not opened in 2s.
async function openChat(p) {
  const { page } = p;
  const opener = page.getByRole("button", { name: /^Open chat/ });
  const sheet = page.getByTestId("chat-sheet");
  await opener.waitFor({ state: "visible", timeout: STEP_MS });
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('button[aria-label^="Open chat"]');
      if (!btn) return false;
      const b = btn.getBoundingClientRect();
      const style = getComputedStyle(btn);
      return b.width >= 40 && b.height >= 40 && style.visibility !== "hidden" && style.display !== "none" && !btn.disabled;
    },
    null,
    { timeout: STEP_MS },
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await opener.click();
  const opened = await sheet.waitFor({ state: "visible", timeout: 2000 }).then(() => true, () => false);
  if (!opened) {
    console.log(`${p.tag}: openChat retry after 2s without chat-sheet`);
    if (await opener.isVisible()) {
      await opener.click();
    }
    await sheet.waitFor({ state: "visible", timeout: STEP_MS });
  }
}

// #2972: the chat closes itself when its sheet is too short one second after it last changed size. That second can end after the
// screen has turned but before the resize event, when the sheet still leaves room for the taller upright prompt. This makes that
// moment happen every time: one-second timers are held from here on, and the first listener of the turn's resize event runs them.
async function turnAsTimerEnds(p, width, height) {
  const { page } = p;
  await page.evaluate(() => {
    const real = { set: window.setTimeout, clear: window.clearTimeout };
    const waiting = new Map();
    window.setTimeout = (fn, ms, ...args) => {
      if (ms !== 1000) return real.set.call(window, fn, ms, ...args);
      const id = real.set.call(window, () => {}, 2 ** 31 - 1);
      waiting.set(id, () => fn(...args));
      return id;
    };
    window.clearTimeout = (id) => { waiting.delete(id); real.clear.call(window, id); };
    window.__timerTurn = null;
    window.addEventListener("resize", () => {
      const due = [...waiting];
      const el = document.querySelector('[data-testid="chat-sheet"]');
      const sheet = el?.getBoundingClientRect().height ?? null;
      // #2999: other one-second timers may be held too. The chat's own is the one that measures the sheet, at once or in a
      // frame it asks for. The turn cancels that frame (#2972), so it is also tried here, against a tall sheet that stays open.
      let measured = false;
      const frame = window.requestAnimationFrame;
      let chat = 0;
      for (const [id, fn] of due) {
        const asked = [];
        measured = false;
        window.requestAnimationFrame = (cb) => { asked.push(cb); return frame.call(window, cb); };
        if (el) el.getBoundingClientRect = () => { measured = true; return Element.prototype.getBoundingClientRect.call(el); };
        window.clearTimeout(id);
        fn();
        window.requestAnimationFrame = frame;
        if (el) el.getBoundingClientRect = () => { measured = true; return { height: Infinity }; };
        for (const cb of asked) cb(performance.now());
        if (el) delete el.getBoundingClientRect;
        if (measured) chat++;
      }
      window.setTimeout = real.set;
      window.clearTimeout = real.clear;
      window.__timerTurn = { ran: due.length, chat, sheet };
    }, { once: true, capture: true });
  });
  await openChat(p);
  await prove(p, "open, timer waiting", "steal");
  await turn(p, width, height);
  const t = await page.evaluate(() => window.__timerTurn);
  check(`${p.tag}: the chat's timer ended during the turn, with the sheet still short`, t?.ran > 0 && t.sheet !== null && t.sheet < 128, t);
  check(`${p.tag}: one of them was the chat's own timer, which measures the sheet`, t?.chat > 0, t);
  // Past the chat's own second, so a close that is only late is seen too.
  await page.waitForTimeout(1500);
  const open = await page.getByTestId("chat-sheet").isVisible();
  check(`${p.tag}: the chat stays open when its timer ends during the turn`, open);
  if (open) await prove(p, "turned as the timer ended", "steal");
}

async function run(seats, size, from) {
  const first = from === "portrait" ? size : { width: size.height, height: size.width };
  const second = { width: first.height, height: first.width };
  const p = await table(seats, first.width, first.height, size.insets ?? NOTCH);
  p.seats = seats;
  const { page } = p;
  for (const kind of ["trade", "steal"]) {
    await fixture(p, kind);
    await openChat(p);
    await prove(p, "open", kind);
    await turn(p, second.width, second.height);
    await prove(p, "rotated", kind);
    await turn(p, first.width, first.height);
    await prove(p, "rotated back", kind);
    // Escape from the chat box closes the top overlay, the chat; the toast or prompt stays.
    await page.locator("#chat-input").focus();
    await page.keyboard.press("Escape");
    await page.getByTestId("chat-sheet").waitFor({ state: "detached" });
    check(`${p.tag} ${kind}: Escape closes the chat and leaves the ${kind === "trade" ? "toast" : "prompt"}`, await (kind === "trade" ? page.getByTestId("trade-toast") : page.getByText("Take from whom?")).isVisible());
  }
  if (first.width === 320 && seats === 4) await turnAsTimerEnds(p, second.width, second.height);
  for (const g of p.guests) await g.close();
  await p.ctx.close();
}

let code = 0;
try {
  for (const seats of SEATS) for (const size of SIZES) for (const from of ["portrait", "landscape"]) await run(seats, size, from);
  check("zero console errors", errors.length === 0, errors.length ? errors.slice(0, 8) : undefined);
  if (fails.length) throw new Error(`${fails.length} check(s) failed`);
  console.log("rotate-overlays-prove: ok");
} catch (e) {
  console.log(`FAIL ${e.message}`);
  if (errors.length) console.log(errors.join("\n"));
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  host.kill("SIGKILL");
}
process.exit(code);
