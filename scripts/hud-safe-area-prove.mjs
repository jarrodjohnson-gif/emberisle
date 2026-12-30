// #475: the in-game HUD keeps every control out of the notch and the home bar. Insets are emulated over CDP (Chromium has
// no standalone display mode; the page's env() is what installing changes), on three phones held both ways:
//   844x390 (47 left, 47 right, 21 bottom), 390x844 (47 top, 34 bottom) and 667x375 (44 left, 44 right, 21 bottom), plus the
//   iPhone Duo's inner and outer displays both ways (#1994).
// At each, in a real practice game against the bots: the roll-off, the first setup outpost with the touch PlaceChip up,
// the setup path, the player's own roll, the main phase, a seat's player menu, the Table menu open, How to play, the trade panel and
// the win screen; and at a real three-seat online table through server/host.mjs, the chat button and the open chat sheet.
// Every time:
// - every visible interactive element (button, link, field, [role=button], tab stop), as far as it shows past any
//   scrolling ancestor (overflow auto or scroll; hidden does not count), lies inside the safe rect;
// - the hole the HUD leaves (`__isle.insets()`) lies inside the safe rect, and every corner of the island, docks
//   included, projects inside that hole once the fit has settled (not checked over a full-screen sheet);
// - every visible control is at least 44x44 px and no visible text is under 11 px (Apple HIG: 44 pt targets, 11 pt
//   smallest type; a CSS px is a point on iPhone);
// - sideways and taller than 440 px, the trade sheet centres on the hole as far as the screen allows (#2014);
// - in setup on a sideways phone, the banner and first-game tip cover no corner of the island (#2012);
// - zero console errors.
// #491: on a sideways phone holding a full hand and every fortune, the column scrolls, and the Roll or End turn button
// (scrolled back to the top, the worst case) still lies fully inside the safe rect and the column's visible rect, and is
// the topmost element at its centre, with no scrolling needed; Tab never lands a control behind the pinned row, the "more
// below" cue meets the row, and the open fortune tray covers the row inside the safe area.
// The chat dock and sheet are Chat.tsx: their controls are measured and listed, and fail the run unless CHAT_PENDING is true
// (#475 left it true; #477 moved the chat buttons into the top row, so they pass; #899 left Open chat as the one button).
// #2052: with --right (npm run hud-safe-area-right-prove) the same practice and online sweeps run with the control column on the
// right (Side set to Right, #2017), on the sideways phones only; tags end in R, and the trade sheet is expected at the mirrored
// shift of styles.css (`:root[data-controls="right"]`).
// Run: npm run hud-safe-area-prove. Port from VITE_PORT, default 8475. Screenshots to test-results/hud-safe-*.png.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "./proof-browser.mjs";
import { sheetAtRest } from "./sheet-at-rest.mjs";
import { createServer } from "vite";

const CHAT_PENDING = false;
// Software GL under a loaded CI runner can take seconds a frame; every wait gets this long.
const STEP_MS = 120_000;
const RIGHT = process.argv.includes("--right");
const PORT = Number(process.env.VITE_PORT) || 8475;
const PHONES = [
  // iPhone SE (1st generation) sideways (#2054): no insets.
  { width: 568, height: 320, insets: { top: 0, right: 0, bottom: 0, left: 0 } },
  { width: 844, height: 390, insets: { top: 0, right: 47, bottom: 21, left: 47 } },
  // iPhone 15, 16 and 17 sideways: the Dynamic Island inset is 59 px on each side.
  { width: 852, height: 393, insets: { top: 0, right: 59, bottom: 21, left: 59 } },
  { width: 390, height: 844, insets: { top: 47, right: 0, bottom: 34, left: 0 } },
  { width: 667, height: 375, insets: { top: 0, right: 44, bottom: 21, left: 44 } },
  // iPhone 17 Pro Max (#625): upright, then sideways with Safari's toolbar showing (410 px) and without (440 px); 956 px wide is the diorama.
  { width: 440, height: 956, insets: { top: 62, right: 0, bottom: 34, left: 0 } },
  { width: 956, height: 440, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
  { width: 956, height: 410, insets: { top: 0, right: 62, bottom: 21, left: 62 } },
  // iPhone Duo (#1994): Apple publishes no point sizes or insets, so these are its panels at 3x (inner 1878x2670 px,
  // outer 1398x2034 px). The Dynamic Island runs along the side of the outer display, so sideways it takes the top edge.
  { width: 890, height: 626, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 626, height: 890, insets: { top: 0, right: 0, bottom: 20, left: 0 } },
  { width: 678, height: 466, insets: { top: 44, right: 0, bottom: 20, left: 0 } },
  { width: 466, height: 678, insets: { top: 0, right: 44, bottom: 20, left: 0 } },
];
const SPECS = RIGHT ? PHONES.filter((p) => p.width > p.height) : PHONES;
mkdirSync("test-results", { recursive: true });

const ROOMS_DIR = mkdtempSync(path.join(tmpdir(), "emberisle-rooms-"));
process.on("exit", () => rmSync(ROOMS_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const host = spawn(process.execPath, ["--import", "./register.mjs", "host.mjs"], {
  cwd: new URL("../server/", import.meta.url),
  env: { ...process.env, PORT: "0", ROOMS_DIR, RESULTS_DIR: `${ROOMS_DIR}/results`, OPEN_CAP: "100" },
});
process.on("exit", () => host.kill());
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
const pending = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : " " + JSON.stringify(detail)}`);
  if (!ok) fails.push(name);
};

async function phone({ width, height, insets }) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.setDefaultTimeout(STEP_MS);
  const tag = `${width}x${height}${RIGHT ? "R" : ""}`;
  if (RIGHT) await ctx.addInitScript(() => localStorage.setItem("emberisle-controls-side", "right"));
  page.on("console", (m) => m.type() === "error" && errors.push(`${tag}: ${m.text()}`));
  page.on("pageerror", (e) => errors.push(`${tag}: ${e}`));
  await (await ctx.newCDPSession(page)).send("Emulation.setSafeAreaInsetsOverride", { insets });
  await page.goto(URL_);
  await page.waitForFunction(() => window.__emberisle);
  if (RIGHT) await page.waitForFunction(() => document.documentElement.dataset.controls === "right");
  return { ctx, page, tag, insets };
}

const game = (page) => page.evaluate(() => window.__emberisle.getState().state);
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: STEP_MS });
const settled = (page) =>
  until(page, () => {
    const i = window.__isle;
    const st = window.__emberisle.getState().state;
    return i?.lastState && i.lastSeq === st.seq && !i.refitDue && !i.glide;
  });

// The layout is stable once every interactive element's box is the same over two animation frames in a row (#2625).
const stable = (page) =>
  page.waitForFunction(
    () => {
      const sig = [...document.querySelectorAll("button, a[href], input, select, textarea, [role=button]")]
        .map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round).join(","); })
        .join("|");
      const w = window.__stableSig;
      window.__stableSig = { sig, n: w && w.sig === sig ? w.n + 1 : 0 };
      return window.__stableSig.n >= 2;
    },
    undefined,
    { timeout: 10_000, polling: "raf" },
  );
// After an action, the state moved on: its seq differs from the one read before (or the ceiling passes and the caller re-reads).
const moved = (page, seq) =>
  page.waitForFunction((s) => window.__emberisle.getState().state.seq !== s, seq, { timeout: 10_000 }).catch(() => {});

// Every visible interactive element against the safe rect, and the island against the hole the HUD leaves.
async function prove(p, moment, { island = true } = {}) {
  const { page, tag, insets } = p;
  await stable(page);
  if (island) await settled(page);
  const m = await page.evaluate(
    ({ insets, island }) => {
      const safe = { l: insets.left, t: insets.top, r: innerWidth - insets.right, b: innerHeight - insets.bottom };
      const env = getComputedStyle(document.body.appendChild(Object.assign(document.createElement("div"), {
        style: "position:fixed;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)",
      })));
      const reached = [env.paddingTop, env.paddingRight, env.paddingBottom, env.paddingLeft].map(parseFloat);
      const sel = 'button, a[href], input, select, textarea, [role="button"], [tabindex]:not([tabindex="-1"])';
      const chat = (el) =>
        !!el.closest('[data-testid="chat-sheet"], section[aria-label="Table chat"]') || /^Open chat/.test(el.getAttribute("aria-label") ?? "");
      // CSS promotes visible overflow-x to auto beside non-visible overflow-y. Probe the independent x rule,
      // restoring the exact inline style before measuring. Only a real horizontal scroller may trim sideways.
      const xOverflow = new WeakMap();
      const horizontal = (a, x, y) => {
        if (x !== "auto" || y === "visible" || y === "clip") return x;
        if (!xOverflow.has(a)) {
          const inline = a.getAttribute("style");
          const { scrollLeft, scrollTop } = a;
          a.style.setProperty("overflow-y", "visible", "important");
          try { xOverflow.set(a, getComputedStyle(a).overflowX); }
          finally {
            if (inline === null) a.removeAttribute("style"); else a.setAttribute("style", inline);
            a.scrollLeft = scrollLeft; a.scrollTop = scrollTop;
          }
        }
        return xOverflow.get(a);
      };
      const out = [];
      const chatOut = [];
      const small = [];
      let seen = 0;
      for (const el of document.querySelectorAll(sel)) {
        if (!el.checkVisibility({ visibilityProperty: true }) || el.closest(".sr-only")) continue;
        // What is on screen: the box clipped, per axis, by every scrolling ancestor; scrolled out of view is not visible.
        // overflow: hidden or clip does not trim (#2916): the page wrapper has it, so a control off the screen would pass.
        const b = el.getBoundingClientRect();
        const label = () => (el.getAttribute("aria-label") || el.getAttribute("data-testid") || el.textContent.trim() || el.tagName).slice(0, 28);
        if (b.width >= 1 && b.height >= 1 && (b.width < 44 - 0.5 || b.height < 44 - 0.5)) small.push(`${label()} ${Math.round(b.width)}x${Math.round(b.height)}`);
        const r = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
        for (let a = el.parentElement; a; a = a.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(a);
          const c = a.getBoundingClientRect();
          if (/auto|scroll/.test(horizontal(a, overflowX, overflowY))) Object.assign(r, { left: Math.max(r.left, c.left), right: Math.min(r.right, c.right) });
          if (/auto|scroll/.test(overflowY)) Object.assign(r, { top: Math.max(r.top, c.top), bottom: Math.min(r.bottom, c.bottom) });
        }
        if (r.right - r.left < 1 || r.bottom - r.top < 1) continue;
        seen++;
        if (r.left >= safe.l - 0.5 && r.top >= safe.t - 0.5 && r.right <= safe.r + 0.5 && r.bottom <= safe.b + 0.5) continue;
        const name = (el.getAttribute("aria-label") || el.getAttribute("data-testid") || el.textContent.trim() || el.tagName).slice(0, 28);
        (chat(el) ? chatOut : out).push(`${name}@${r.left | 0},${r.top | 0}-${r.right | 0},${r.bottom | 0}`);
      }
      const tiny = [];
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode()); ) {
        const el = n.parentElement;
        if (!n.textContent.trim() || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || el.closest(".sr-only")) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 11) tiny.push(`${fs}px "${n.textContent.trim().slice(0, 24)}"`);
      }
      if (!island) return { reached, seen, out, chatOut, small, tiny };
      const isle = window.__isle;
      const st = window.__emberisle.getState().state;
      const ins = isle.insets();
      const hole = { l: ins.left, t: ins.top, r: innerWidth - ins.right, b: innerHeight - ins.bottom };
      const holeSafe = hole.l >= safe.l && hole.t >= safe.t && hole.r <= safe.r && hole.b <= safe.b;
      const corners = [];
      for (const v of st.vertices) {
        const q = isle.screenOf(v.id);
        // A dock's pier and boat reach 0.7 world units out along the coast, at the waterline.
        const m = isle.coastMiter.get(v.id);
        const pts = v.harbor ? [q, isle.screenAt(v.x + m.mx * 0.7, 0.1, v.z + m.mz * 0.7)] : [q];
        // A dock may come to the hole's edge (the diorama fit puts the nearest one there), not past it: half a pixel of float.
        // #1509 (owner card q1515-table-look, B: "crop the side boats, keep every dock button on screen"): in the upright overhead
        // view a side dock's boat may run off the side edges; it stays inside the hole's top and bottom. Corners keep the whole hole.
        const upright = innerHeight > innerWidth && isle.view === "overhead";
        const room = (p, i) => (upright && i > 0 ? Math.min(p.y - hole.t, hole.b - p.y) : Math.min(p.x - hole.l, hole.r - p.x, p.y - hole.t, hole.b - p.y));
        if (pts.some((p, i) => room(p, i) < -0.5)) corners.push(`${v.id}@${q.x | 0},${q.y | 0}`);
      }
      return {
        reached, seen, out, chatOut, small, tiny, play: isle.view !== "free", vertices: st.vertices.length, corners, holeSafe,
        hole: Object.fromEntries(Object.entries(hole).map(([k, v]) => [k, Math.round(v)])),
      };
    },
    { insets, island },
  );
  const want = [insets.top, insets.right, insets.bottom, insets.left];
  check(`${tag} ${moment}: the inset emulation reached env()`, m.reached.every((v, i) => v === want[i]), m.reached);
  check(`${tag} ${moment}: all ${m.seen} visible controls inside the safe area`, m.seen > 0 && m.out.length === 0, m.out.length ? m.out : undefined);
  check(`${tag} ${moment}: every visible control is at least 44x44 px`, m.small.length === 0, m.small.length ? m.small : undefined);
  check(`${tag} ${moment}: no visible text under 11 px`, m.tiny.length === 0, m.tiny.length ? m.tiny.slice(0, 8) : undefined);
  if (m.chatOut.length) {
    if (CHAT_PENDING) {
      console.log(`PEND ${tag} ${moment}: chat controls under an inset (Chat.tsx) ${JSON.stringify(m.chatOut)}`);
      pending.push(`${tag} ${moment}`);
    } else check(`${tag} ${moment}: chat controls inside the safe area`, false, m.chatOut);
  }
  if (island) {
    check(`${tag} ${moment}: the HUD hole is inside the safe area`, m.play && m.holeSafe, m.hole);
    check(`${tag} ${moment}: all ${m.vertices} island corners and docks inside the hole`, m.vertices === 54 && m.corners.length === 0, m.corners.length ? m.corners.slice(0, 6) : undefined);
  }
  // #1994: the floating banner and first-game tip never sit under the seat row, whatever the top inset.
  const under = await page.evaluate(() => {
    const seats = [...document.querySelectorAll("[data-menu-trigger]")].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect());
    const hit = [];
    for (const el of document.querySelectorAll('[data-testid="banner"], [data-testid="first-game-coach"]')) {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      // A tip in the sideways column scrolls with it (#3342): only what the column shows of it can sit on a seat.
      const col = el.closest(".hud-col")?.getBoundingClientRect() ?? r;
      const b = { left: r.left, right: r.right, top: Math.max(r.top, col.top), bottom: Math.min(r.bottom, col.bottom) };
      if (b.bottom <= b.top) continue;
      if (seats.some((s) => b.left < s.right - 0.5 && b.right > s.left + 0.5 && b.top < s.bottom - 0.5 && b.bottom > s.top + 0.5)) hit.push(`${el.dataset.testid}@${b.left | 0},${b.top | 0}-${b.right | 0},${b.bottom | 0}`);
    }
    return hit;
  });
  check(`${tag} ${moment}: the banner and tip clear the seat row`, under.length === 0, under.length ? under : undefined);
  // #2012: on a sideways phone in setup the column is mostly empty, so the banner and the tip sit in it and cover no corner of
  // the island (beside the column they covered its top row on every sideways phone). A corner's marker is 24 px across.
  if (island && /^setup/.test(moment) && p.page.viewportSize().width > p.page.viewportSize().height) {
    const over = await page.evaluate(() => {
      const isle = window.__isle;
      const hit = [];
      for (const el of document.querySelectorAll('[data-testid="banner"], [data-testid="first-game-coach"]')) {
        if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
        const b = el.getBoundingClientRect();
        for (const v of window.__emberisle.getState().state.vertices) {
          const q = isle.screenOf(v.id);
          if (q.x > b.left - 12 && q.x < b.right + 12 && q.y > b.top - 12 && q.y < b.bottom + 12) hit.push(`${el.dataset.testid} over ${v.id}@${q.x | 0},${q.y | 0}`);
        }
      }
      return hit;
    });
    check(`${tag} ${moment}: the banner and tip cover no corner of the island`, over.length === 0, over.length ? over.slice(0, 4) : undefined);
  }
  await page.screenshot({ path: `test-results/hud-safe-${tag}-${moment.replace(/[^a-z0-9]+/gi, "-")}.png` });
}

// #2014: sideways, a sheet centres on the island's hole (284 px from the left, 12 from the right, plus the side insets), as
// far as keeps it 12 px short of the right inset, so it stops cutting across the HUD column. At 440 px tall or less it stays centred on the screen; upright it is
// centred on the tray it covers (#3428), in the middle between the side gutters (16 px, or the inset where it is larger).
async function centred(p, moment, sel) {
  const { page, tag, insets } = p;
  const m = await page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    const t = document.querySelector("[data-hud-stack]").getBoundingClientRect();
    return { tray: (t.left + t.right) / 2, mid: (r.left + r.right) / 2, width: r.width, w: innerWidth, h: innerHeight };
  }, sel);
  // Right column: the sheet shifts left by up to 136 px (plus half the inset difference), as far as keeps it 12 px past the left inset.
  const shift = RIGHT ? Math.min(0, Math.max(-136 + (insets.left - insets.right) / 2, m.width / 2 - m.w / 2 + 12 + insets.left)) : null;
  const want = m.w > m.h && m.h > 440
    ? RIGHT ? m.w / 2 + shift : Math.max(m.w / 2, Math.min(m.w / 2 + 136 + (insets.left - insets.right) / 2, m.w - m.width / 2 - 12 - insets.right))
    : m.h > m.w ? (Math.max(16, insets.left) + m.w - Math.max(16, insets.right)) / 2 : m.w / 2;
  check(`${tag} ${moment}: the sheet centres on the island's hole as far as the screen allows`, Math.abs(m.mid - want) <= 1, { mid: Math.round(m.mid), want: Math.round(want) });
  if (m.h > m.w) check(`${tag} ${moment}: upright the tray has the same centre`, Math.abs(m.tray - want) <= 1, { tray: Math.round(m.tray), want: Math.round(want) });
}

// A full hand and every fortune held, the column scrolled to its top: the primary action stays reachable (#491).
async function pinned(p, moment, name, mustScroll) {
  const { page, tag, insets } = p;
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    const me = st.players.find((x) => x.id === g.getState().localId);
    for (const r of Object.keys(me.resources)) me.resources[r] = 5;
    for (const k of Object.keys(me.hidden)) me.hidden[k] = 2;
    for (const k of Object.keys(me.boughtThisTurn)) me.boughtThisTurn[k] = 0;
    st.playedCard = false;
    st.seq += 1;
    // Fixture, not a product change: an error line (a real stack row, as after a refused build) is added because the build
    // row got a line shorter with its 44 px tiles (build-ready-prove), and the pinned-row checks need the column to overflow.
    g.setState({ state: st, error: st.phase === "main" ? "The bank is short of ore. ".repeat(16) : "The bank is short of ore." });
  });
  await page.waitForFunction(() => /The bank is short of ore\./.test(document.body.innerText), undefined, { timeout: 10_000 });
  await stable(page);
  const btn = page.getByRole("button", { name, exact: true });
  await btn.waitFor({ timeout: STEP_MS });
  const m = await btn.evaluate((el, insets) => {
    let sc = el.parentElement;
    while (sc && getComputedStyle(sc).overflowY !== "auto") sc = sc.parentElement;
    sc.scrollTop = 0;
    const b = el.getBoundingClientRect();
    const top = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
    return {
      scrolls: sc.scrollHeight > sc.clientHeight,
      inside: b.left >= insets.left && b.top >= insets.top && b.right <= innerWidth - insets.right && b.bottom <= innerHeight - insets.bottom,
      box: [b.left, b.top, b.right, b.bottom].map(Math.round),
      topmost: el.contains(top),
      inScroller: b.top >= sc.getBoundingClientRect().top && b.bottom <= sc.getBoundingClientRect().bottom,
      tall: b.height >= 44,
    };
  }, insets);
  if (mustScroll) check(`${tag} ${moment}: the column scrolls (full hand, every fortune)`, m.scrolls);
  check(`${tag} ${moment}: ${name} is inside the safe area, 44 px tall, uncovered, scrolled to the top`, m.inside && m.topmost && m.inScroller && m.tall, m.box);
  if (!mustScroll) return;
  // Keyboard: Tab through the column from its top; every focused control stays uncovered (the pinned row does not hide it),
  // and the "more below" cue does not sit under that row.
  await page.evaluate(() => {
    const sc = document.querySelector('[data-testid="turn-banner"]').closest("[data-hud-stack]");
    sc.scrollTop = 0;
    sc.querySelector("button").focus();
  });
  const seen = [];
  for (let i = 0; i < 30; i++) {
    const f = await page.evaluate(() => {
      const el = document.activeElement;
      const sc = document.querySelector('[data-testid="turn-banner"]').closest("[data-hud-stack]");
      if (!sc.contains(el)) return null;
      const b = el.getBoundingClientRect();
      const top = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      const cue = document.querySelector('[data-testid="hud-more-below"]')?.getBoundingClientRect();
      const end = [...sc.querySelectorAll("button")].find((x) => x.textContent.trim() === "End turn")?.parentElement.getBoundingClientRect();
      return {
        name: (el.getAttribute("aria-label") || el.textContent.trim()).slice(0, 24),
        y: [Math.round(b.top), Math.round(b.bottom)],
        uncovered: el.contains(top),
        cueClear: !cue || !end || Math.abs(cue.bottom - end.top) <= 1,
      };
    });
    if (!f) break;
    seen.push(f);
    await page.keyboard.press("Tab");
  }
  const bad = seen.filter((f) => !f.uncovered);
  check(`${tag} ${moment}: Tab through ${seen.length} column controls, none hidden behind the pinned row`, seen.length > 3 && bad.length === 0, bad.length ? bad : undefined);
  check(`${tag} ${moment}: the "more below" cue sits above the pinned row`, seen.every((f) => f.cueClear));
  // The fortune tray (#423) rises from the column's bottom edge over the pinned row: it covers the bar cleanly, inside the viewport.
  await page.getByRole("button", { name: /^(Play fortune|Fortunes)/ }).click();
  const tray = await page.getByRole("dialog").first().waitFor({ timeout: STEP_MS }).then(() =>
    page.waitForFunction(() => {
      const d = document.querySelector("#fortune-title")?.closest('[role="dialog"]');
      return !!d && d.getAnimations().every((a) => a.playState === "finished");
    }, null, { timeout: STEP_MS }),
  ).then(() =>
    page.evaluate((insets) => {
      const t = document.querySelector("#fortune-title").closest('[role="dialog"]').getBoundingClientRect();
      const sc = document.querySelector('[data-testid="turn-banner"]').closest("[data-hud-stack]");
      const end = [...sc.querySelectorAll("button")].find((x) => x.textContent.trim() === "End turn");
      const b = end.parentElement.getBoundingClientRect();
      const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      return {
        covers: !!hit?.closest('[role="dialog"]'),
        inside: t.left >= insets.left && t.top >= insets.top && t.right <= innerWidth - insets.right && t.bottom <= innerHeight - insets.bottom,
        box: [t.left, t.top, t.right, t.bottom].map(Math.round),
      };
    }, insets),
  );
  check(`${tag} ${moment}: the open fortune tray covers the pinned row and sits inside the safe area`, tray.covers && tray.inside, tray);
  await page.keyboard.press("Escape");
  await page.locator("#fortune-title").waitFor({ state: "detached", timeout: STEP_MS });
  check(
    `${tag} ${moment}: Escape closes the tray and focus returns to Fortunes`,
    await page.evaluate(() => /^(Play fortune|Fortunes?)/.test(document.activeElement?.textContent ?? "")),
  );
}

// #2017 + #2019: on the iPhone Duo's inner screen (890x626) with the column on the right (data-controls="right"),
// GapLog or GapChat sits 8 px above the right-side column and matches its edges.
async function proveGapRight(p, moment, testId) {
  const { page, tag, insets } = p;
  await page.evaluate(() => window.__emberisle.getState().setControlsSide("right"));
  await page.waitForFunction(
    (id) => {
      const stack = document.querySelector("[data-hud-stack]")?.getBoundingClientRect();
      return (
        document.documentElement.dataset.controls === "right" &&
        !!document.querySelector(`[data-testid="${id}"]`) &&
        !!stack &&
        stack.left > innerWidth / 2
      );
    },
    testId,
    { timeout: 5000 },
  ).catch(() => {});
  const m = await page.evaluate((id) => {
    const box = (sel) => {
      const r = document.querySelector(sel)?.getBoundingClientRect();
      return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null;
    };
    return {
      root: document.documentElement.dataset.controls,
      w: innerWidth,
      card: box(`[data-testid="${id}"]`),
      stack: box("[data-hud-stack]"),
      inputs: document.querySelectorAll("#chat-input").length,
    };
  }, testId);
  const c = m.card;
  const s = m.stack;
  const rightEdge = m.w - Math.max(12, insets.right);
  const placed =
    m.root === "right" &&
    !!c &&
    !!s &&
    s.left > m.w / 2 &&
    Math.abs(s.right - rightEdge) <= 1 &&
    s.top - c.bottom >= 7.5 &&
    s.top - c.bottom <= 8.5 &&
    Math.abs(c.left - s.left) < 1 &&
    Math.abs(c.right - s.right) < 1 &&
    c.bottom - c.top >= 120;
  check(`${tag} ${moment}: ${testId} sits 8 px above the right-side column and matches its edges`, placed, m);
  return m;
}

// One practice game against the bots, through its real phases.
async function practice(spec) {
  const p = await phone(spec);
  const { page } = p;
  await page.getByRole("button", { name: "Play with bots", exact: true }).click();
  await until(page, () => window.__emberisle.getState().state?.phase === "rollOff");
  const roll = page.getByRole("button", { name: "Roll", exact: true });
  await roll.waitFor({ timeout: STEP_MS });
  await prove(p, "roll-off");

  // A tie rolls again; the bots roll on their own.
  for (let g = await game(page); g.phase === "rollOff"; g = await game(page)) {
    if (await roll.isVisible()) await roll.click();
    await moved(page, g.seq);
  }

  // Setup: the first outpost is tapped on the board, which brings up the touch PlaceChip.
  await until(page, () => {
    const s = window.__emberisle.getState();
    return s.state.phase === "setupSettle" && s.state.current === s.localId;
  });
  await prove(p, "setup");
  // A tap that lands while a slow frame is still settling the camera can miss the mark, so it is re-read and tapped
  // again (it never places: the chip still has to be pressed).
  const chip = page.getByTestId("place-chip");
  for (let tries = 0; !(await chip.isVisible()); tries++) {
    if (tries === 5) throw new Error("setup: five taps on a legal corner brought up no PlaceChip");
    await settled(page);
    const spot = await page.evaluate(() => {
      const id = window.__emberisle.getState().highlights().vertices[0];
      return window.__isle.screenOf(id);
    });
    await page.touchscreen.tap(spot.x, spot.y);
    await chip.waitFor({ timeout: STEP_MS / 4 }).catch(() => {});
  }
  await prove(p, "setup PlaceChip");
  await page.getByTestId("place-chip").click();
  await until(page, () => window.__emberisle.getState().state.phase === "setupRoad");
  await prove(p, "setup path");

  // The rest of setup by the store, as the board's pick would; then wait for the player's own roll.
  for (;;) {
    const s = await page.evaluate(() => {
      const g = window.__emberisle.getState();
      return { phase: g.state.phase, mine: g.state.current === g.localId, seq: g.state.seq };
    });
    if (s.phase === "roll" && s.mine) break;
    if (s.mine && s.phase === "setupSettle") await page.evaluate(() => { const g = window.__emberisle.getState(); g.pickVertex(g.highlights().vertices[0]); });
    else if (s.mine && s.phase === "setupRoad") await page.evaluate(() => { const g = window.__emberisle.getState(); g.pickEdge(g.highlights().edges[0]); });
    else if (s.mine && s.phase === "robber") await page.evaluate(() => { const g = window.__emberisle.getState(); g.pickHex(g.highlights().hexes[0]); });
    await moved(page, s.seq);
  }
  await roll.waitFor({ timeout: STEP_MS });
  await prove(p, "roll");
  if (spec.width > spec.height) await pinned(p, "roll, full hand", "Roll");
  await roll.click();

  // A 7 sends the wayfarer first; then the main phase.
  for (;;) {
    const s = await page.evaluate(() => {
      const g = window.__emberisle.getState();
      return { seq: g.state.seq, phase: g.state.phase, mine: g.state.current === g.localId, steal: g.pendingSteal?.targets[0] ?? null, discard: g.state.discardNeeded[g.localId] ?? 0 };
    });
    if (s.phase === "main" && s.mine) break;
    if (s.steal) await page.evaluate((id) => window.__emberisle.getState().chooseSteal(id), s.steal);
    else if (s.mine && s.phase === "robber") await page.evaluate(() => { const g = window.__emberisle.getState(); g.pickHex(g.highlights().hexes[0]); });
    else if (s.phase === "discard" && s.discard > 0) {
      await page.evaluate((n) => {
        const g = window.__emberisle.getState();
        const me = g.state.players.find((x) => x.id === g.localId);
        const give = {};
        for (const r of Object.keys(me.resources)) {
          const k = Math.min(me.resources[r], n);
          if (k) give[r] = k;
          n -= k;
        }
        g.dispatch({ type: "discard", resources: give });
      }, s.discard);
    }
    await moved(page, s.seq);
  }
  await page.getByRole("button", { name: "End turn" }).waitFor({ timeout: STEP_MS });
  await prove(p, "main");
  // #2054: a swing banner in the middle of a game must not move the stack or hide the event line (#459), at any sideways size.
  if (spec.width > spec.height) {
    const read = () => page.evaluate(() => ({ hand: Math.round(document.querySelector('[data-testid="hand-dock"]').getBoundingClientRect().top), event: [...document.querySelectorAll(".hud-col .tray-event")].every((e) => getComputedStyle(e).display !== "none") }));
    const before = await read();
    await page.evaluate(() => window.__emberisle.setState({ banner: "Ember rolled 9!" }));
    await page.waitForTimeout(150);
    const during = await read();
    await page.evaluate(() => window.__emberisle.setState({ banner: null }));
    check(`${p.tag} main: a swing banner leaves the hand where it is and the event line showing`, during.hand === before.hand && during.event === true, { before, during });
  }
  // #2018 (owner card 2026-12-01, A with bots): over a sideways column with room for it (at least 140 px, the iPhone Duo's inner
  // screen) the log card sits 8 px above the column, as wide as it; a phone's column leaves no such room and shows none.
  if (spec.width > spec.height) {
    const tag = p.tag;
    const roomH = await page.evaluate(() => Math.round(document.querySelector('[data-testid="hud-above"]')?.getBoundingClientRect().height ?? 0));
    if (roomH >= 140) await page.getByTestId("gap-log").waitFor({ timeout: STEP_MS }).catch(() => {});
    const room = await page.evaluate(() => {
      const box = (sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, left: r.left, right: r.right } : null; };
      return { card: box('[data-testid="gap-log"]'), stack: box("[data-hud-stack]") };
    });
    const c = room.card;
    const placed = !c || (c.bottom <= room.stack.top - 7.5 && Math.abs(c.left - room.stack.left) < 1 && Math.abs(c.right - room.stack.right) < 1 && c.bottom - c.top >= 120);
    check(`${tag} log card over the column only with room for it, 8 px above it and as wide`, (roomH >= 140) === !!c && placed, { roomH, ...room });
    if (spec.width === 890) check(`${tag} the Duo's inner screen has the room and the log card`, !!c, { roomH });
    if (spec.width === 890 && !RIGHT) {
      await proveGapRight(p, "main, right column", "gap-log");
      await page.evaluate(() => window.__emberisle.getState().setControlsSide("left"));
      await until(page, () => {
        const stack = document.querySelector("[data-hud-stack]")?.getBoundingClientRect();
        return document.documentElement.dataset.controls === "left" && !!stack && stack.left < innerWidth / 2;
      });
    }
  }
  if (spec.width > spec.height) await pinned(p, "main, full hand", "End turn", true);

  // A seat's player menu, the Table menu and the trade panel, each opened by its own control.
  // The player's own seat: in its main phase the menu carries the bank trade row.
  const seat = page.locator(`[data-menu-trigger="${await page.evaluate(() => window.__emberisle.getState().localId)}"]`);
  await seat.click();
  await page.getByTestId("player-menu").getByRole("button").first().waitFor({ timeout: STEP_MS });
  await sheetAtRest(page.getByTestId("player-menu"));
  await prove(p, "player menu", { island: false });
  // #3428: a phone's sheet has a backdrop, which takes this press where the card is and closes the sheet.
  await seat.click({ force: true });
  await page.getByTestId("player-menu").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Table menu" }).click();
  await page.getByTestId("table-menu").waitFor();
  await prove(p, "Table menu open", { island: false });
  await page.getByRole("button", { name: "How to play" }).click();
  await page.getByRole("dialog", { name: "How to play" }).waitFor();
  await sheetAtRest(page.getByRole("dialog", { name: "How to play" }));
  await prove(p, "How to play", { island: false });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "How to play" }).waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Trade", exact: true }).click();
  await page.getByTestId("trade-panel").waitFor();
  await sheetAtRest(page.getByTestId("trade-panel"));
  await prove(p, "trade panel", { island: false });
  await centred(p, "trade panel", ".trade-composer");
  await page.keyboard.press("Escape");
  await page.getByTestId("trade-panel").waitFor({ state: "detached" });

  // The win screen, on the real final state shape: this seat reaches the end.
  await page.evaluate(() => {
    const g = window.__emberisle;
    const st = structuredClone(g.getState().state);
    st.phase = "over";
    st.winner = g.getState().localId;
    st.seq += 1;
    g.setState({ state: st });
  });
  await page.getByTestId("win-headline").waitFor({ timeout: STEP_MS });
  await prove(p, "win screen", { island: false });
  await p.ctx.close();
}

// A three-seat online table: the phone hosts, two small tabs join. The chat dock only exists online.
async function online(spec) {
  const p = await phone(spec);
  const { page } = p;
  const guests = [];
  await page.getByRole("button", { name: "Host a table" }).click();
  const code = (await page.getByTestId("table-code").textContent()).trim();
  for (let i = 0; i < 2; i++) {
    // Small, so their islands cost software GL little and the phone under test keeps its frames.
    const g = await browser.newPage({ viewport: { width: 360, height: 400 } });
    g.setDefaultTimeout(STEP_MS);
    g.on("pageerror", (e) => errors.push(`guest: ${e}`));
    await g.goto(`${URL_}&code=${code}`);
    await g.getByRole("button", { name: `Join table ${code}`, exact: true }).click({ timeout: STEP_MS });
    await g.getByTestId("table-code").waitFor({ timeout: STEP_MS });
    // Guests are scaffolding: the keyboard presses their buttons without waiting on their island's frames.
    await g.getByRole("button", { name: "Ready", exact: true }).press("Enter");
    guests.push(g);
  }
  await page.getByRole("button", { name: "Ready", exact: true }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await until(page, () => window.__emberisle.getState().state?.phase === "rollOff");
  await page.getByRole("button", { name: /^Open chat/ }).waitFor({ timeout: STEP_MS });
  await prove(p, "online, chat closed");
  // #2018 (owner card 2026-12-01, B online): with room over the column the table chat sits there while the dock is shut, and
  // never beside the open dock (one chat input on the page).
  if (spec.width === 890) await page.getByTestId("gap-chat").waitFor({ timeout: STEP_MS }).catch(() => {});
  const gapShut = await page.evaluate(() => ({ chat: !!document.querySelector('[data-testid="gap-chat"]'), inputs: document.querySelectorAll("#chat-input").length }));
  check(`${spec.width}x${spec.height} online, chat closed: the chat over the column only on the Duo's inner screen`, gapShut.chat === (spec.width === 890), gapShut);
  if (spec.width === 890 && !RIGHT) {
    const gapRight = await proveGapRight(p, "online, right column", "gap-chat");
    check(`${spec.width}x${spec.height} online, right column: one chat input`, gapRight.inputs === 1, gapRight);
    await page.evaluate(() => window.__emberisle.getState().setControlsSide("left"));
    await until(page, () => {
      const stack = document.querySelector("[data-hud-stack]")?.getBoundingClientRect();
      return document.documentElement.dataset.controls === "left" && !!document.querySelector('[data-testid="gap-chat"]') && !!stack && stack.left < innerWidth / 2;
    });
    // #2019 review note: pressing Enter outside inputs with GapChat mounted opens the dock and hands focus to its #chat-input.
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press("Enter");
    await page.getByTestId("chat-sheet").waitFor({ timeout: STEP_MS });
    await page.waitForFunction(
      () => {
        const sheetInput = document.querySelector('[data-testid="chat-sheet"] #chat-input');
        return !!sheetInput && document.activeElement === sheetInput;
      },
      null,
      { timeout: 2000 },
    ).catch(() => {});
    const handoff = await page.evaluate(() => {
      const sheetInput = document.querySelector('[data-testid="chat-sheet"] #chat-input');
      return {
        sheet: !!document.querySelector('[data-testid="chat-sheet"]'),
        gapChat: !!document.querySelector('[data-testid="gap-chat"]'),
        inputs: document.querySelectorAll("#chat-input").length,
        focused: !!sheetInput && document.activeElement === sheetInput,
      };
    });
    check(`${spec.width}x${spec.height} online, Enter from GapChat: opens dock and focuses dock chat input`, handoff.sheet && !handoff.gapChat && handoff.inputs === 1 && handoff.focused, handoff);
    await page.keyboard.press("Escape");
    await page.getByTestId("chat-sheet").waitFor({ state: "detached", timeout: STEP_MS });
    await page.getByRole("button", { name: /^Open chat/ }).waitFor({ timeout: STEP_MS });
    // #2051: lines shown in the card over the column are read; counting starts when the card goes away.
    const badge = () =>
      page.evaluate(() => ({
        count: document.querySelector('[data-testid="chat-unread"]')?.textContent ?? null,
        label: document.querySelector('button[aria-label^="Open chat"]')?.getAttribute("aria-label") ?? null,
        gap: !!document.querySelector('[data-testid="gap-chat"]'),
      }));
    const say = async (n, tag) => {
      const before = await page.evaluate(() => window.__emberisle.getState().chat.length);
      for (let i = 0; i < n; i++) await guests[0].evaluate((t) => window.__emberisle.getState().sendChat(t), `${tag} ${i}`);
      await until(page, ([b, k]) => window.__emberisle.getState().chat.length >= b + k, [before, n]);
    };
    await say(2, "under the card");
    const shown = await badge();
    check(`${spec.width}x${spec.height} online, GapChat showing: 2 lines are read (no badge, label "Open chat")`, shown.gap && shown.count === null && shown.label === "Open chat", shown);
    await page.setViewportSize({ width: 844, height: 390 });
    await until(page, () => !document.querySelector('[data-testid="gap-chat"]'));
    await say(1, "card gone");
    const away = await badge();
    check("844x390 after GapChat unmounts: counting starts again from 0 (badge 1)", !away.gap && away.count === "1", away);
    await page.setViewportSize({ width: spec.width, height: spec.height });
    await page.getByTestId("gap-chat").waitFor({ timeout: STEP_MS });
    const back = await badge();
    check(`${spec.width}x${spec.height} GapChat mounts again: the badge clears`, back.count === null && back.label === "Open chat", back);
    await page.setViewportSize({ width: 844, height: 390 });
    await until(page, () => !document.querySelector('[data-testid="gap-chat"]'));
    await say(2, "no card");
    const none = await badge();
    check("844x390 with no GapChat: 2 lines show a badge of 2", none.count === "2", none);
    await page.setViewportSize({ width: spec.width, height: spec.height });
    await page.getByTestId("gap-chat").waitFor({ timeout: STEP_MS });
  }
  await page.getByRole("button", { name: /^Open chat/ }).click();
  await page.getByTestId("chat-sheet").waitFor();
  const gapOpen = await page.evaluate(() => ({ chat: !!document.querySelector('[data-testid="gap-chat"]'), inputs: document.querySelectorAll("#chat-input").length }));
  check(`${spec.width}x${spec.height} online, chat open: no chat over the column, one chat input`, !gapOpen.chat && gapOpen.inputs === 1, gapOpen);
  await prove(p, "online, chat open", { island: false });
  for (const g of guests) await g.close();
  await p.ctx.close();
}

let code = 0;
try {
  for (const spec of SPECS) {
    await practice(spec);
    await online(spec);
  }
  check("zero console errors", errors.length === 0, errors.length ? errors.slice(0, 8) : undefined);
  if (pending.length) console.log(`note ${pending.length} moments have chat controls under an inset, pending Chat.tsx (#475)`);
  if (fails.length) throw new Error(`${fails.length} check(s) failed`);
  console.log("hud-safe-area-prove: ok");
} catch (e) {
  console.log(`FAIL ${e.message}`);
  if (errors.length) console.log(errors.join("\n"));
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  host.kill();
  if (host.exitCode === null && host.signalCode === null) await Promise.race([once(host, "exit"), new Promise((r) => setTimeout(r, 3000).unref())]);
}
process.exit(code);
