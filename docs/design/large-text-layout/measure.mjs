// The measurements behind docs/design/large-text-layout.md (#3044). Not a proof and not run by CI: it reads the running game and
// writes tables and pictures. Text is drawn in DejaVu Sans, as in CI (scripts/proof-browser.mjs).
// Run from the repo root:
//   node docs/design/large-text-layout/measure.mjs budget <out.csv> [--part 0/3] [--css rules.css]
//       every size, inset, text scale, phase and held-Fortune state in fixtures.csv; `--part` splits the list for parallel runs,
//       `--css` adds a file of rules above 100% text
//   node docs/design/large-text-layout/measure.mjs shots <dir> [--css rules.css] [--sizes 320x568,...] [--seats 6]
//       today at 100% and 200% as <size>-100.jpg and <size>-200.jpg, the same deal with the css file's rules at 200% as
//       <size>-mock.jpg, and rendered.csv. Without --css only today is read.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "vite";
import { chromium } from "../../../scripts/proof-browser.mjs";

const [mode, out] = process.argv.slice(2);
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
if (!["budget", "shots"].includes(mode) || !out) throw new Error("usage: measure.mjs budget <out.csv> | shots <dir>");
const PHASES = ["main", "roll", "robber", "setupSettle", "setupRoad"];
const css = arg("--css") ? readFileSync(arg("--css"), "utf8") : null;
const SEATS = Number(arg("--seats") ?? 4);

const vite = await createServer({ server: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
await vite.listen();
const url = `http://127.0.0.1:${vite.httpServer.address().port}/`;
const browser = await chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

// One page per pointer, on the same dealt table every run: two outposts and two paths a seat, and no goods lit up.
async function open(touch) {
  const context = await browser.newContext({ viewport: { width: 800, height: 600 }, isMobile: touch, hasTouch: touch, deviceScaleFactor: 1, reducedMotion: "reduce" });
  await context.addInitScript(() => localStorage.setItem("emberisle-water", "simple"));
  const page = await context.newPage();
  page.on("pageerror", (e) => { throw e; });
  const cdp = await context.newCDPSession(page);
  await page.goto(url);
  await page.waitForFunction(() => window.__isle?.renders > 0, null, { timeout: 60_000 });
  await page.getByRole("button", { name: "Pass and play", exact: true }).click();
  await page.waitForFunction(() => window.__emberisle?.getState().state && window.__isle.lastState, null, { timeout: 60_000 });
  await page.evaluate(async (seats) => {
    const { createGame } = await import("/src/lib/game/board.ts");
    const { createExpandedGame } = seats > 4 ? await import("/src/lib/game/expanded.ts") : {};
    const names = ["Ember", "Seat 2", "Seat 3", "Seat 4", "Seat 5", "Seat 6"].slice(0, seats).map((name) => ({ name }));
    const st = (createExpandedGame ?? createGame)({ seed: 3044, humans: names, bots: 0 });
    const land = st.vertices.filter((v) => v.hexes.length === 3);
    const step = Math.floor(land.length / (2 * seats));
    st.players.forEach((p, i) => {
      for (let k = 0; k < 2; k++) {
        const v = land[(i * 2 + k) * step];
        v.building = { playerId: p.id, kind: "outpost" };
        const e = st.edges.find((e) => (e.va === v.id || e.vb === v.id) && !e.path);
        if (e) e.path = p.id;
      }
      p.resources = { timber: 4, clay: 3, wool: 2, grain: 5, ore: 2 };
    });
    st.log = ["Ember places first, then Seat 2, Seat 3, and Seat 4."];
    window.__table = st;
  }, SEATS);
  return { page, cdp };
}

const put = (page, phase, held) => page.evaluate(([phase, held]) => {
  const g = window.__emberisle;
  const st = structuredClone(window.__table);
  st.current = st.players[0].id;
  st.phase = phase;
  st.dice = [3, 5];
  st.seq = g.getState().state.seq + 1;
  for (const p of st.players) p.hidden = { ...p.hidden, plenty: held };
  g.setState({ state: st, localId: st.current, buildMode: "none", banner: null, error: null });
}, [phase, held]);

// Every permanent box, once it has held still for four frames, at least seven after the change.
const read = (page) => page.evaluate(async () => {
  const q = (s) => document.querySelector(s);
  const box = (e) => { const b = e?.getBoundingClientRect(); return b && b.width > 0 && b.height > 0 && e.checkVisibility({ visibilityProperty: true }) ? { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height } : null; };
  let last = "", same = 0;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    const strip = q('.hud-header [data-testid="seat-strip"]');
    const now = {
      hole: window.__isle.insets(), w: innerWidth, h: innerHeight,
      header: box(q(".hud-header > div")), over: !!q("[data-head=column]"), strip: box(strip),
      rail: strip ? null : box(q("aside .seat-card")), seat: box(q(".seat-card")), menu: box(q('.hud-header [aria-label="Table menu"]')),
      tray: box(q("[data-hud-stack]")), column: q("[data-hud-stack]").classList.contains("hud-col"),
      status: box(q(".tray-top")), hand: box(q('[data-testid="hand-dock"]')), actions: box(q(".hud-actions, .hud-roll, .tray-idle, .tray-extra")),
      numbers: box(q(".tray-numbers, .my-numbers")), footer: box(q(".end-footer")),
      scroll: Math.max(0, q("[data-hud-stack]").scrollHeight - q("[data-hud-stack]").clientHeight),
    };
    const sig = JSON.stringify(now);
    same = sig === last ? same + 1 : 0;
    last = sig;
    if (i >= 7 && same >= 3) return now;
  }
  throw new Error("the table never held still");
});

// How far the permanent boxes reach past the room declared for the island, each side, with the 12 px of clearance.
function excess(m, safe, side) {
  const [T, R, B, L] = safe;
  const reach = {
    top: m.over ? 12 + Math.max(0, T - 12) : m.header.bottom + 12,
    right: 12 + R, bottom: 12 + B, left: 12 + L,
  };
  if (m.column) reach[side] = (side === "left" ? m.tray.right : m.w - m.tray.left) + 12;
  else reach.bottom = m.h - m.tray.top + 12;
  if (m.rail) reach.left = m.rail.right + 12;
  return ["top", "right", "bottom", "left"].map((k) => Math.max(0, +(reach[k] - m.hole[k]).toFixed(2)));
}
const dim = (b) => (b ? `${+b.width.toFixed(2)}x${+b.height.toFixed(2)}` : "-");
const zoom = (page, scale) => page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, 16 * scale);

if (mode === "budget") {
  const [part, parts] = (arg("--part") ?? "0/1").split("/").map(Number);
  const fixtures = readFileSync(new URL("fixtures.csv", import.meta.url), "utf8").trim().split("\n").slice(1).filter((_, i) => i % parts === part);
  writeFileSync(out, "width,height,pointer,safe,side,scale,phase,held,header,strip,seat,menu,tray,status,hand,actions,numbers,footer,scroll,hole,room,excess\n");
  for (const pointer of ["touch", "mouse"]) {
    const mine = fixtures.map((l) => l.split(",")).filter((f) => f[2] === pointer);
    if (!mine.length) continue;
    const { page, cdp } = await open(pointer === "touch");
    // The board is not drawn meanwhile: only the HUD's layout and the declared room are read.
    await page.evaluate(() => window.__isle.renderer.setAnimationLoop(null));
    for (const [w, h, , safe, side] of mine) {
      const [top, right, bottom, left] = safe.split("/").map(Number);
      await page.setViewportSize({ width: +w, height: +h });
      await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top, right, bottom, left } });
      await page.evaluate((s) => window.__emberisle.getState().setControlsSide(s), side);
      for (const scale of [1, 1.5, 2]) {
        await zoom(page, scale);
        const style = css && scale > 1 ? await page.addStyleTag({ content: css }) : null;
        for (const phase of PHASES) for (const held of [1, 0]) {
          await put(page, phase, held);
          const m = await read(page);
          const o = m.hole;
          appendFileSync(out, [w, h, pointer, safe, side, scale * 100, phase, held, ...["header", "strip", "seat", "menu", "tray", "status", "hand", "actions", "numbers", "footer"].map((k) => dim(m[k])), m.scroll,
            [o.top, o.right, o.bottom, o.left].map((v) => +v.toFixed(2)).join("/"), `${+(m.w - o.left - o.right).toFixed(2)}x${+(m.h - o.top - o.bottom).toFixed(2)}`, excess(m, [top, right, bottom, left], side).join("/")].join(",") + "\n");
        }
        await style?.evaluate((e) => e.remove());
      }
    }
    await page.context().close();
  }
} else {
  mkdirSync(out, { recursive: true });
  const all = ["320x568", "568x320", "390x844", "844x390", "440x956", "956x440", "800x600m", "1280x720m"];
  const sizes = (arg("--sizes")?.split(",") ?? all);
  const rows = ["size,pointer,seats,text,mock,header,menu,tray,status,hand,actions,numbers,footer,seat,statusFont,seats shown,controls,off screen,under 44 px,not pressed,smallest text,board points,points covered,excess"];
  for (const touch of [true, false]) {
    const mine = sizes.filter((s) => s.endsWith("m") !== touch);
    if (!mine.length) continue;
    const { page } = await open(touch);
    for (const name of mine) {
      const size = name.replace("m", "");
      const [width, height] = size.split("x").map(Number);
      await page.setViewportSize({ width, height });
      for (const [scale, mock] of css ? [[1, false], [2, false], [2, true]] : [[1, false], [2, false]]) {
        const style = mock ? await page.addStyleTag({ content: css }) : null;
        await zoom(page, scale);
        await put(page, "main", 1);
        // The rule cuts the newest event after a whole word: a word that is one box of its own is never cut.
        if (mock) await page.evaluate(() => { const e = document.querySelector(".tray-event"); e.innerHTML = e.textContent.split(" ").map((w) => `<span data-w>${w}</span>`).join(" "); });
        await page.evaluate(() => { const i = window.__isle; i.resize?.(); i.wake?.(); });
        await page.waitForFunction(() => { const i = window.__isle; return i.landReady !== false && !i.refitDue && !i.glide && !document.querySelector(".goods-lit, .goods-tab, .hand-offer-delta, [data-testid=banner]"); }, null, { timeout: 30_000, polling: 100 });
        const m = await read(page);
        const got = await page.evaluate(() => {
          const seen = (e) => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1 && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !e.closest(".sr-only"); };
          const controls = [...document.querySelectorAll(".hud-header button, [data-hud-stack] button, aside button")].filter(seen);
          const scrolls = (e) => { for (let p = e.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1) return true; return false; };
          const label = (e) => (e.querySelector('[data-testid="seat-name"]')?.firstChild.nodeValue || e.getAttribute("aria-label") || e.textContent).replace(/\s+/g, " ").trim().slice(0, 24);
          const off = [], small = [], covered = [];
          for (const e of controls) {
            const b = e.getBoundingClientRect();
            if (b.width < 43.5 || b.height < 43.5) small.push(label(e));
            if (b.left < -0.5 || b.top < -0.5 || b.right > innerWidth + 0.5 || b.bottom > innerHeight + 0.5) { off.push(label(e) + (scrolls(e) ? " (scrolls)" : "")); continue; }
            const at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            if (!e.contains(at)) covered.push(label(e));
          }
          // A seat is shown when its dot and all its points are inside the strip or rail, clear of the menu button.
          const strip = document.querySelector('[data-testid="seat-strip"]')?.getBoundingClientRect();
          const cards = [...document.querySelectorAll(".seat-card")];
          const shown = cards.filter((c) => [c.querySelector(".seat-dot"), c.querySelector('[data-testid="seat-vp"]')].every((e) => {
            const b = e.getBoundingClientRect();
            return !strip || (b.left >= strip.left - 0.5 && b.right <= strip.right + 0.5);
          })).length;
          let min = 99;
          const walk = document.createTreeWalker(document.querySelector("[data-hud-stack]").ownerDocument.body, NodeFilter.SHOW_TEXT);
          for (let n; (n = walk.nextNode()); ) if (n.nodeValue.trim() && n.parentElement.closest(".hud-header, [data-hud-stack], aside") && seen(n.parentElement)) min = Math.min(min, parseFloat(getComputedStyle(n.parentElement).fontSize));
          const isle = window.__isle, st = window.__emberisle.getState().state;
          const solid = [document.querySelector(".hud-header > div"), document.querySelector("[data-hud-stack]"), ...document.querySelectorAll("aside .seat-card")].filter(Boolean).map((e) => e.getBoundingClientRect());
          const points = st.vertices.map((v) => isle.screenOf(v.id));
          return {
            font: getComputedStyle(document.querySelector(".turn-instruction")).fontSize, shown: `${shown} of ${cards.length}`, controls: controls.length, off, small, covered, min,
            points: points.length, under: points.filter((p) => solid.some((b) => p.x > b.left && p.x < b.right && p.y > b.top && p.y < b.bottom)).length,
          };
        });
        const list = (a) => (a.length ? `${a.length}: ${a.join("; ")}` : "0").replaceAll(",", " ");
        rows.push([size, touch ? "touch" : "mouse", SEATS, scale * 100, mock ? "yes" : "no", ...["header", "menu", "tray", "status", "hand", "actions", "numbers", "footer", "seat"].map((k) => dim(m[k])), got.font, got.shown, got.controls, list(got.off), list(got.small), list(got.covered), got.min, got.points, got.under,
          excess(m, [0, 0, 0, 0], "left").join("/")].join(","));
        await page.screenshot({ path: `${out}/${size}-${mock ? "mock" : scale * 100}.jpg`, type: "jpeg", quality: 89 });
        await style?.evaluate((e) => e.remove());
      }
    }
    await page.context().close();
  }
  writeFileSync(`${out}/rendered.csv`, rows.join("\n") + "\n");
  console.log(rows.join("\n"));
}
await browser.close();
await vite.close();
